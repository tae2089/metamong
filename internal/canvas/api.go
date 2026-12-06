package canvas

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/jsonschema-go/jsonschema"

	"github.com/tae2089/metamong/internal/surface"
	"github.com/tae2089/metamong/internal/uierr"
)

const (
	apiTimeout        = 10 * time.Second
	apiMaxBody        = 1 << 20
	apiMaxQueryFields = 16
	apiMaxArgBytes    = 4096
)

var apiName = regexp.MustCompile("^[A-Za-z0-9_.]{1,80}$")

// RunningStores gives API requests the lifetime of the running agent session.
type RunningStores interface {
	RunningStore(sessionID string) (*surface.Store, <-chan struct{}, error)
}

// APICall identifies a declared action and carries its resolved parameters.
type APICall struct {
	SessionID string         `json:"session_id"`
	SurfaceID string         `json:"surface_id"`
	Revision  uint64         `json:"revision"`
	Operation string         `json:"operation"`
	Arguments map[string]any `json:"arguments"`
}

type apiConfig struct {
	URL    string             `json:"url"`
	Query  []string           `json:"query"`
	Result *jsonschema.Schema `json:"result"`
	Bearer string             `json:"bearer,omitempty"`
}

type apiOperation struct {
	endpoint *url.URL
	query    []string
	result   *jsonschema.Resolved
	bearer   string
}

// API is a separate WebView binding for user-registered read operations.
type API struct {
	stores     RunningStores
	path       string
	saveMu     sync.Mutex
	mu         sync.RWMutex // guards operations
	operations map[string]apiOperation
	client     http.Client
	pending    sync.Map
}

// LoadAPI loads the user's registry. A missing file disables all operations.
func LoadAPI(stores RunningStores, path string) (*API, error) {
	api := &API{
		stores: stores,
		path:   path,
		client: http.Client{CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		}},
	}
	operations, _, err := readAPIConfig(path)
	if err != nil {
		return api, err
	}
	api.operations = operations
	return api, nil
}

// readAPIConfig reads and compiles the operations saved at path. A missing
// file or an empty path means no operations.
func readAPIConfig(path string) (map[string]apiOperation, map[string]apiConfig, error) {
	if path == "" {
		return nil, nil, nil
	}
	entry, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil, nil
	}
	if err != nil || !entry.Mode().IsRegular() {
		return nil, nil, uierr.New("api_config_invalid", "canvas API config must be a private regular file")
	}
	//nolint:gosec // G304: the app supplies the user-config path, never the WebView.
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, uierr.New("api_config_invalid", "cannot open canvas API config")
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !os.SameFile(entry, info) || info.Mode().Perm()&0o077 != 0 || info.Size() > apiMaxBody {
		return nil, nil, uierr.New("api_config_invalid", "canvas API config must be a private regular file of at most 1 MiB")
	}
	var configs map[string]apiConfig
	decoder := json.NewDecoder(io.LimitReader(f, apiMaxBody+1))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&configs); err != nil || decoder.Decode(new(any)) != io.EOF {
		return nil, nil, uierr.New("api_config_invalid", "invalid canvas API config")
	}
	operations := make(map[string]apiOperation, len(configs))
	for name, config := range configs {
		operation, err := compileOperation(name, config)
		if err != nil {
			return nil, nil, err
		}
		operations[name] = operation
	}
	return operations, configs, nil
}

// Register saves a new user-configured read operation and enables it immediately.
func (a *API) Register(name, endpoint string, query []string, schema string) error {
	if a.path == "" || len(schema) > apiMaxBody {
		return uierr.New("api_config_save_failed", "cannot save the API config")
	}
	var result jsonschema.Schema
	if json.Unmarshal([]byte(schema), &result) != nil {
		return uierr.New("api_schema_invalid", "invalid response JSON Schema")
	}
	config := apiConfig{URL: endpoint, Query: query, Result: &result}
	operation, err := compileOperation(name, config)
	if err != nil {
		return err
	}
	// saveMu serializes the read-modify-write of the config file; mu only
	// guards the swap, so Run is not blocked by disk IO.
	a.saveMu.Lock()
	defer a.saveMu.Unlock()
	operations, configs, err := readAPIConfig(a.path)
	if err != nil {
		return err
	}
	if _, exists := configs[name]; exists {
		return uierr.New("api_name_taken", "API operation name already registered")
	}
	if configs == nil {
		configs = make(map[string]apiConfig)
		operations = make(map[string]apiOperation)
	}
	configs[name] = config
	if err := saveAPIConfig(a.path, configs); err != nil {
		return err
	}
	operations[name] = operation
	a.mu.Lock()
	a.operations = operations
	a.mu.Unlock()
	return nil
}

func saveAPIConfig(path string, configs map[string]apiConfig) error {
	dir := filepath.Dir(path)
	data, err := json.MarshalIndent(configs, "", "  ")
	if err != nil || len(data) > apiMaxBody {
		return uierr.New("api_config_invalid", "API config is over 1 MiB or invalid")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return uierr.New("api_config_save_failed", "cannot create the API config directory")
	}
	file, err := os.CreateTemp(dir, ".canvas-api-*")
	if err != nil {
		return uierr.New("api_config_save_failed", "cannot save the API config")
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(data)
	closeErr := file.Close()
	if writeErr != nil || closeErr != nil || os.Rename(file.Name(), path) != nil {
		return uierr.New("api_config_save_failed", "cannot save the API config")
	}
	return nil
}

// Check tests a registered operation and reports only connection or schema status.
func (a *API) Check(ctx context.Context, name string, args map[string]any) error {
	operation, ok := a.operation(name)
	if !ok {
		return uierr.New("api_unknown_operation", "unknown API operation")
	}
	endpoint, err := operation.bind(args)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, apiTimeout)
	defer cancel()
	_, err = a.get(ctx, operation, &endpoint)
	return err
}

func (a *API) operation(name string) (apiOperation, bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	operation, ok := a.operations[name]
	return operation, ok
}

func compileOperation(name string, config apiConfig) (apiOperation, error) {
	if !apiName.MatchString(name) || name == "constructor" || name == "prototype" || name == "__proto__" {
		return apiOperation{}, uierr.New("api_name_invalid", "invalid canvas API operation name")
	}
	endpoint, err := url.Parse(config.URL)
	if err != nil || !allowedEndpoint(endpoint) || strings.ContainsAny(config.Bearer, "\r\n") {
		return apiOperation{}, fmt.Errorf("%w: operation %q", uierr.New("api_endpoint_invalid", "invalid endpoint or credential"), name)
	}
	seen := make(map[string]bool, len(config.Query))
	if len(config.Query) > apiMaxQueryFields {
		return apiOperation{}, fmt.Errorf("%w: operation %q", uierr.New("api_query_invalid", "too many query parameters"), name)
	}
	fixed := endpoint.Query()
	for _, field := range config.Query {
		if !apiName.MatchString(field) || seen[field] || fixed.Has(field) {
			return apiOperation{}, fmt.Errorf("%w: operation %q", uierr.New("api_query_invalid", "invalid query schema"), name)
		}
		seen[field] = true
	}
	if config.Result == nil {
		return apiOperation{}, fmt.Errorf("%w: operation %q", uierr.New("api_schema_invalid", "missing result schema"), name)
	}
	result, err := config.Result.Resolve(nil)
	if err != nil {
		return apiOperation{}, fmt.Errorf("%w: operation %q", uierr.New("api_schema_invalid", "invalid result schema"), name)
	}
	return apiOperation{endpoint, config.Query, result, config.Bearer}, nil
}

func allowedEndpoint(u *url.URL) bool {
	if u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return false
	}
	return u.Scheme == "https" || (u.Scheme == "http" && net.ParseIP(u.Hostname()).IsLoopback())
}

// ListOperations returns the sorted names of all user-registered read operations.
func (a *API) ListOperations() []string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	names := make([]string, 0, len(a.operations))
	for name := range a.operations {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

// Fetch executes a registered read operation for a Declarative Mod and returns
// the decoded JSON value after schema validation.
func (a *API) Fetch(ctx context.Context, name string, args map[string]any) (any, error) {
	operation, ok := a.operation(name)
	if !ok {
		return nil, uierr.New("api_unknown_operation", "unknown API operation")
	}
	if args == nil {
		args = map[string]any{}
	}
	endpoint, err := operation.bind(args)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, apiTimeout)
	defer cancel()
	body, err := a.get(ctx, operation, &endpoint)
	if err != nil {
		return nil, err
	}
	var decoded any
	if err := json.Unmarshal(body, &decoded); err != nil {
		return nil, uierr.New("api_response_invalid", "invalid API response JSON")
	}
	return decoded, nil
}

// Run starts one read request for the current revision of a card.
func (a *API) Run(ctx context.Context, call APICall) (json.RawMessage, error) {
	operation, ok := a.operation(call.Operation)
	if !ok {
		return nil, uierr.New("api_unknown_operation", "unknown API operation")
	}
	store, exited, err := a.stores.RunningStore(call.SessionID)
	if err != nil {
		return nil, uierr.New(uierr.CodeNotRunning, "session not running")
	}
	card, changed, ok := store.Observe(call.SurfaceID, call.Revision)
	if !ok || !declaresAPI(card, call.Operation) {
		return nil, uierr.New("api_not_allowed", "API operation not allowed on this card")
	}
	endpoint, err := operation.bind(call.Arguments)
	if err != nil {
		return nil, err
	}
	key := [2]string{call.SessionID, call.SurfaceID}
	if _, busy := a.pending.LoadOrStore(key, struct{}{}); busy {
		return nil, uierr.New("api_busy", "an API request for this card is in progress")
	}
	defer a.pending.Delete(key)
	return a.read(ctx, operation, endpoint, exited, changed)
}

func (op apiOperation) bind(args map[string]any) (url.URL, error) {
	endpoint := *op.endpoint
	if args == nil || len(args) != len(op.query) {
		return url.URL{}, uierr.New("api_args_mismatch", "API arguments do not match the operation")
	}
	values := endpoint.Query()
	for _, field := range op.query {
		value, ok := args[field].(string)
		if !ok || len(value) > apiMaxArgBytes {
			return url.URL{}, uierr.New("api_arg_too_long", "API argument is not a string within the size limit").With("field", field).With("limit", apiMaxArgBytes)
		}
		values.Set(field, value)
	}
	endpoint.RawQuery = values.Encode()
	return endpoint, nil
}

func (a *API) read(ctx context.Context, op apiOperation, endpoint url.URL, exited, changed <-chan struct{}) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(ctx, apiTimeout)
	defer cancel()
	if apiStale(exited, changed) {
		return nil, uierr.New("card_changed", "the card or session changed")
	}
	go func() {
		select {
		case <-exited:
			cancel()
		case <-changed:
			cancel()
		case <-ctx.Done():
		}
	}()
	body, err := a.get(ctx, op, &endpoint)
	if apiStale(exited, changed) {
		return nil, uierr.New("card_changed", "the card or session changed")
	}
	return body, err
}

func apiStale(exited, changed <-chan struct{}) bool {
	select {
	case <-exited:
		return true
	case <-changed:
		return true
	default:
		return false
	}
}

func (a *API) get(ctx context.Context, op apiOperation, endpoint *url.URL) (json.RawMessage, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil, uierr.New("api_request_failed", "cannot build the API request")
	}
	if op.bearer != "" {
		req.Header.Set("Authorization", "Bearer "+op.bearer)
	}
	req.Header.Set("Accept", "application/json")
	response, err := a.client.Do(req)
	if err != nil {
		return nil, uierr.New("api_unreachable", "cannot reach the API or it timed out")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, uierr.New("api_http_status", "API request failed").With("status", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, apiMaxBody+1))
	if err != nil || len(body) > apiMaxBody {
		return nil, uierr.New("api_response_invalid", "cannot read the API response or it is over the size limit")
	}
	var data any
	if json.Unmarshal(body, &data) != nil || op.result.Validate(data) != nil {
		return nil, uierr.New("api_response_mismatch", "API response does not match the operation's result shape")
	}
	return body, nil
}

func declaresAPI(card surface.Surface, operation string) bool {
	if card.Kind != surface.KindA2UI || card.Input == surface.InputCancelled || card.Input == surface.InputTimeout {
		return false
	}
	type component struct {
		ID     string `json:"id"`
		Type   string `json:"component"`
		Action struct {
			Event struct {
				Name    string `json:"name"`
				Context struct {
					Operation string `json:"operation"`
				} `json:"context"`
			} `json:"event"`
		} `json:"action"`
	}
	type batch struct {
		SurfaceID  string            `json:"surfaceId"` //nolint:tagliatelle // A2UI wire name.
		Components []json.RawMessage `json:"components"`
	}
	var messages []struct {
		Create batch `json:"createSurface"`    //nolint:tagliatelle // A2UI wire name.
		Update batch `json:"updateComponents"` //nolint:tagliatelle // A2UI wire name.
	}
	if json.Unmarshal(card.Payload, &messages) != nil {
		return false
	}
	buttons := make(map[string]bool)
	for _, message := range messages {
		for _, update := range []batch{message.Create, message.Update} {
			if update.SurfaceID != card.ID {
				continue
			}
			for _, raw := range update.Components {
				var c component
				if json.Unmarshal(raw, &c) == nil {
					buttons[c.ID] = c.Type == "Button" &&
						c.Action.Event.Name == "metamong_api" && c.Action.Event.Context.Operation == operation
				}
			}
		}
	}
	for _, declared := range buttons {
		if declared {
			return true
		}
	}
	return false
}
