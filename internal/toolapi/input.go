package toolapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/tae2089/metamong/internal/surface"
)

// DefaultInputTimeout is the request_input wait limit when the agent does not
// set timeout_seconds.
const DefaultInputTimeout = 3300 * time.Second

// MaxInputTimeoutSeconds is the largest timeout_seconds request_input accepts.
const MaxInputTimeoutSeconds = int(DefaultInputTimeout / time.Second)

// InputStatus is how a request_input call ended.
type InputStatus string

const (
	// InputSubmitted means the user submitted the form.
	InputSubmitted = InputStatus(surface.InputSubmitted)
	// InputCancelled means the user cancelled, a newer request replaced the
	// form, the agent stopped waiting, or the session ended.
	InputCancelled = InputStatus(surface.InputCancelled)
	// InputTimeout means the wait limit passed.
	InputTimeout = InputStatus(surface.InputTimeout)
)

// ErrNoPendingInput is returned by Submit and Cancel when no request waits on
// that surface and revision.
var ErrNoPendingInput = errors.New("no pending input request")

// ErrNilInputs is returned by NewHandler when inputs is nil.
var ErrNilInputs = errors.New("toolapi inputs is nil")

// InputClosed tells the frontend that a form stopped waiting.
type InputClosed struct {
	SurfaceID string      `json:"surface_id"`
	Revision  uint64      `json:"revision"`
	Status    InputStatus `json:"status"`
}

// InputNotifier receives InputClosed after a request ends. Called without
// holding any Inputs lock.
type InputNotifier interface {
	InputClosed(c InputClosed)
}

type inputResult struct {
	status InputStatus
	values map[string]any
}

type pendingInput struct {
	revision uint64
	done     chan inputResult
}

// Inputs tracks request_input calls that wait for user submission.
type Inputs struct {
	notifier InputNotifier

	mu      sync.Mutex
	pending map[string]*pendingInput
	closed  bool
}

// NewInputs returns an empty Inputs tracker. A nil notifier disables callbacks.
func NewInputs(n InputNotifier) *Inputs {
	return &Inputs{notifier: n, pending: make(map[string]*pendingInput)}
}

// Submit ends the request waiting on surfaceID at revision with values.
func (in *Inputs) Submit(surfaceID string, revision uint64, values map[string]any) error {
	if values == nil {
		values = map[string]any{}
	}
	return in.finish(surfaceID, revision, inputResult{status: InputSubmitted, values: values})
}

// Cancel ends the request waiting on surfaceID at revision as cancelled.
func (in *Inputs) Cancel(surfaceID string, revision uint64) error {
	return in.finish(surfaceID, revision, inputResult{status: InputCancelled})
}

// CancelAll ends every waiting request as cancelled.
func (in *Inputs) CancelAll() {
	in.mu.Lock()
	in.closed = true
	ended := make([]InputClosed, 0, len(in.pending))
	for id, p := range in.pending {
		delete(in.pending, id)
		p.done <- inputResult{status: InputCancelled}
		ended = append(ended, InputClosed{SurfaceID: id, Revision: p.revision, Status: InputCancelled})
	}
	in.mu.Unlock()
	for _, c := range ended {
		in.notify(c)
	}
}

func (in *Inputs) wait(surfaceID string, revision uint64) *pendingInput {
	p := &pendingInput{revision: revision, done: make(chan inputResult, 1)}
	in.mu.Lock()
	ended := p
	if cur := in.pending[surfaceID]; !in.closed && (cur == nil || cur.revision < revision) {
		in.pending[surfaceID] = p
		ended = cur
	}
	if ended != nil {
		ended.done <- inputResult{status: InputCancelled}
	}
	in.mu.Unlock()
	if ended != nil {
		in.notify(InputClosed{SurfaceID: surfaceID, Revision: ended.revision, Status: InputCancelled})
	}
	return p
}

func (in *Inputs) finish(surfaceID string, revision uint64, r inputResult) error {
	in.mu.Lock()
	p := in.pending[surfaceID]
	if p == nil || p.revision != revision {
		in.mu.Unlock()
		return fmt.Errorf("%w: surface %q revision %d", ErrNoPendingInput, surfaceID, revision)
	}
	delete(in.pending, surfaceID)
	p.done <- r
	in.mu.Unlock()
	in.notify(InputClosed{SurfaceID: surfaceID, Revision: revision, Status: r.status})
	return nil
}

func (in *Inputs) notify(c InputClosed) {
	if in.notifier != nil {
		in.notifier.InputClosed(c)
	}
}

type requestInputInput struct {
	SurfaceID      string  `json:"surface_id"`
	Title          string  `json:"title,omitempty"`
	Payload        []any   `json:"payload"`
	Page           *string `json:"page,omitempty"`
	TimeoutSeconds *int    `json:"timeout_seconds,omitempty"`
}

type requestInputOutput struct {
	Status InputStatus    `json:"status"`
	Values map[string]any `json:"values,omitempty"`
}

// MarshalJSON always writes values for a submitted result and omits it for
// cancelled and timeout.
func (o requestInputOutput) MarshalJSON() ([]byte, error) {
	if o.Status != InputSubmitted {
		type plain requestInputOutput
		return json.Marshal(plain(o))
	}
	values := o.Values
	if values == nil {
		values = map[string]any{}
	}
	return json.Marshal(struct {
		Status InputStatus    `json:"status"`
		Values map[string]any `json:"values"`
	}{Status: o.Status, Values: values})
}

func handleRequestInput(ctx context.Context, r Renderer, inputs *Inputs, in requestInputInput) (requestInputOutput, error) {
	timeout := DefaultInputTimeout
	if in.TimeoutSeconds != nil {
		sec := *in.TimeoutSeconds
		if sec < 1 || sec > MaxInputTimeoutSeconds {
			return requestInputOutput{}, fmt.Errorf("%w: timeout_seconds must be between 1 and %d", errInvalidInput, MaxInputTimeoutSeconds)
		}
		timeout = time.Duration(sec) * time.Second
	}
	page, err := pageName(in.Page)
	if err != nil {
		return requestInputOutput{}, err
	}
	if in.Payload == nil {
		return requestInputOutput{}, fmt.Errorf("%w: payload is required", surface.ErrInvalidSurface)
	}
	payload, err := json.Marshal(in.Payload)
	if err != nil {
		return requestInputOutput{}, fmt.Errorf("%w: encode payload: %w", surface.ErrInvalidSurface, err)
	}
	stored, _, err := r.Render(surface.Surface{
		ID:      in.SurfaceID,
		Kind:    surface.KindA2UI,
		Title:   in.Title,
		Payload: payload,
		Page:    page,
		Display: surface.DisplayCard,
		Input:   surface.InputWaiting,
	})
	if err != nil {
		return requestInputOutput{}, toolError("request_input", err)
	}

	p := inputs.wait(stored.ID, stored.Revision)
	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case res := <-p.done:
		return requestInputOutput{Status: res.status, Values: res.values}, nil
	case <-timer.C:
		if err := inputs.finish(stored.ID, stored.Revision, inputResult{status: InputTimeout}); err == nil {
			res := <-p.done
			return requestInputOutput{Status: res.status, Values: res.values}, nil
		}
		res := <-p.done
		return requestInputOutput{Status: res.status, Values: res.values}, nil
	case <-ctx.Done():
		if err := inputs.finish(stored.ID, stored.Revision, inputResult{status: InputCancelled}); err == nil {
			res := <-p.done
			return requestInputOutput{Status: res.status, Values: res.values}, nil
		}
		res := <-p.done
		return requestInputOutput{Status: res.status, Values: res.values}, nil
	}
}
