package mcpserver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/doodlincorp/metamong/internal/surface"
)

// DefaultInputTimeout is the request_input wait limit when the agent does not
// set timeout_seconds. It is shorter than the 1 hour per-server timeout of
// Claude Code, so Metamong returns "timeout" first.
const DefaultInputTimeout = 3300 * time.Second

// MaxInputTimeoutSeconds is the largest timeout_seconds request_input
// accepts. A longer wait would outlive Claude Code's per-server timeout.
const MaxInputTimeoutSeconds = int(DefaultInputTimeout / time.Second)

// InputStatus is how a request_input call ended. Its values are the ended
// surface.InputState values, so a status converts to the stored form state.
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
// that surface and revision. A late action from a replaced form gets it.
var ErrNoPendingInput = errors.New("no pending input request")

// ErrNilInputs is returned by NewHandler when inputs is nil.
var ErrNilInputs = errors.New("mcp inputs is nil")

// InputClosed tells the frontend that a form stopped waiting, so it can make
// the form read-only.
type InputClosed struct {
	SurfaceID string      `json:"surface_id"`
	Revision  uint64      `json:"revision"`
	Status    InputStatus `json:"status"`
}

// InputNotifier receives InputClosed after a request ends. It is called
// without holding any Inputs lock.
type InputNotifier interface {
	InputClosed(c InputClosed)
}

type inputResult struct {
	status InputStatus
	values map[string]any
}

type pendingInput struct {
	revision uint64
	done     chan inputResult // buffered 1; receives exactly one result
}

// Inputs tracks request_input calls that wait for the user. One request can
// wait per surface. The surface revision of the rendered form identifies the
// request, so an action from a replaced form does not reach the new one.
type Inputs struct {
	notifier InputNotifier

	mu      sync.Mutex
	pending map[string]*pendingInput
	closed  bool // set by CancelAll; later requests end at once
}

// NewInputs returns an empty Inputs. A nil notifier means no notification.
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

// CancelAll ends every waiting request as cancelled. Call it when the
// session ends. Requests that arrive later end as cancelled at once, so a
// call racing with shutdown does not wait for its timeout.
func (in *Inputs) CancelAll() {
	in.mu.Lock()
	in.closed = true
	ended := make([]InputClosed, 0, len(in.pending))
	for id, p := range in.pending {
		delete(in.pending, id)
		p.done <- inputResult{status: InputCancelled} // cannot block; see wait
		ended = append(ended, InputClosed{SurfaceID: id, Revision: p.revision, Status: InputCancelled})
	}
	in.mu.Unlock()
	for _, c := range ended {
		in.notify(c)
	}
}

// wait registers a request for surfaceID at revision. The request with the
// higher revision wins: an older request on the same surface ends as
// cancelled, and a request older than the one already waiting ends as
// cancelled at once. Render and wait are not atomic, so two calls on one
// surface can register in either order; the revision decides, because the
// higher revision is the form on screen. After CancelAll every new request
// ends as cancelled at once.
func (in *Inputs) wait(surfaceID string, revision uint64) *pendingInput {
	p := &pendingInput{revision: revision, done: make(chan inputResult, 1)}
	in.mu.Lock()
	ended := p
	if cur := in.pending[surfaceID]; !in.closed && (cur == nil || cur.revision < revision) {
		in.pending[surfaceID] = p
		ended = cur
	}
	// Sending under the lock cannot block: done has buffer 1 and only a
	// request just removed from (or never added to) pending gets a result.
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
	p.done <- r // cannot block; see wait
	in.mu.Unlock()
	in.notify(InputClosed{SurfaceID: surfaceID, Revision: revision, Status: r.status})
	return nil
}

func (in *Inputs) notify(c InputClosed) {
	if in.notifier != nil {
		in.notifier.InputClosed(c)
	}
}

const requestInputDescription = `Show a form card on the Metamong canvas and wait until the user submits it, cancels it, or the time limit passes.

payload is the full A2UI v1.0 message list, with the same rules as render_ui kind "a2ui". Give the submit button an event action whose context binds the inputs, for example {"event": {"name": "submit", "context": {"name": {"@path": "/name"}}}} with a TextField value {"@path": "/name"}. The resolved context is the values returned to you. A functionCall action does not submit. The card has its own cancel button.

Result status:
- "submitted": values holds the form values.
- "cancelled": the user cancelled, a newer request_input on the same surface_id replaced this one, or the session ended.
- "timeout": timeout_seconds passed (default and maximum 3300).

After the request ends the form becomes read-only.`

type requestInputInput struct {
	SurfaceID      string  `json:"surface_id" jsonschema:"form card identifier; a new request on the same value cancels the waiting one"`
	Title          string  `json:"title,omitempty" jsonschema:"card title shown as plain text"`
	Payload        []any   `json:"payload" jsonschema:"A2UI v1.0 message list with input components"`
	Page           *string `json:"page,omitempty" jsonschema:"page name, 1 to 40 characters without surrounding whitespace or control characters; omit to keep the current page or use the default page for a new form"`
	TimeoutSeconds *int    `json:"timeout_seconds,omitempty" jsonschema:"wait limit in seconds, 1 to 3300; default 3300"`
}

type requestInputOutput struct {
	Status InputStatus    `json:"status"`
	Values map[string]any `json:"values,omitempty"`
}

// MarshalJSON always writes values for a submitted result, even when the form
// had no fields, and leaves it out for cancelled and timeout (spec §5.2).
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
	}{o.Status, values})
}

func requestInput(r Renderer, in *Inputs) mcp.ToolHandlerFor[requestInputInput, requestInputOutput] {
	return func(ctx context.Context, _ *mcp.CallToolRequest, args requestInputInput) (*mcp.CallToolResult, requestInputOutput, error) {
		page, err := pageName(args.Page)
		if err != nil {
			return nil, requestInputOutput{}, err
		}
		timeout := DefaultInputTimeout
		if args.TimeoutSeconds != nil {
			if n := *args.TimeoutSeconds; n <= 0 || n > MaxInputTimeoutSeconds {
				return nil, requestInputOutput{}, fmt.Errorf("%w: timeout_seconds must be between 1 and %d, got %d", errInvalidInput, MaxInputTimeoutSeconds, n)
			}
			timeout = time.Duration(*args.TimeoutSeconds) * time.Second
		}
		var payload json.RawMessage
		if args.Payload != nil {
			b, err := json.Marshal(args.Payload)
			if err != nil {
				return nil, requestInputOutput{}, fmt.Errorf("%w: encode payload: %w", surface.ErrInvalidSurface, err)
			}
			payload = b
		}
		stored, _, err := r.Render(surface.Surface{
			ID:      args.SurfaceID,
			Kind:    surface.KindA2UI,
			Title:   args.Title,
			Payload: payload,
			Input:   surface.InputWaiting,
			Page:    page,
			Display: surface.DisplayCard,
		})
		if err != nil {
			return nil, requestInputOutput{}, toolError("request_input", err)
		}

		p := in.wait(stored.ID, stored.Revision)
		timer := time.NewTimer(timeout)
		defer timer.Stop()

		select {
		case res := <-p.done:
			return nil, requestInputOutput{Status: res.status, Values: res.values}, nil
		case <-timer.C:
			_ = in.finish(stored.ID, stored.Revision, inputResult{status: InputTimeout})
		case <-ctx.Done():
			_ = in.finish(stored.ID, stored.Revision, inputResult{status: InputCancelled})
		}
		// finish fails only when another path already ended the request; in
		// both cases exactly one result is in p.done.
		res := <-p.done
		return nil, requestInputOutput{Status: res.status, Values: res.values}, nil
	}
}
