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
	"strings"
	"sync"
	"time"

	"github.com/google/jsonschema-go/jsonschema"

	"github.com/doodlincorp/metamong/internal/surface"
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
		return nil, nil, errors.New("canvas API config must be a private regular file")
	}
	//nolint:gosec // G304: the app supplies the user-config path, never the WebView.
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, errors.New("cannot open canvas API config")
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !os.SameFile(entry, info) || info.Mode().Perm()&0o077 != 0 || info.Size() > apiMaxBody {
		return nil, nil, errors.New("canvas API config must be a private regular file of at most 1 MiB")
	}
	var configs map[string]apiConfig
	decoder := json.NewDecoder(io.LimitReader(f, apiMaxBody+1))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&configs); err != nil || decoder.Decode(new(any)) != io.EOF {
		return nil, nil, errors.New("invalid canvas API config")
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
		return errors.New("API 설정을 저장할 수 없습니다")
	}
	var result jsonschema.Schema
	if json.Unmarshal([]byte(schema), &result) != nil {
		return errors.New("응답 JSON Schema가 올바르지 않습니다")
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
		return errors.New("이미 등록된 API 작업 이름입니다")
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
		return errors.New("API 설정이 1 MiB 제한을 초과했거나 올바르지 않습니다")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return errors.New("API 설정 디렉터리를 만들 수 없습니다")
	}
	file, err := os.CreateTemp(dir, ".canvas-api-*")
	if err != nil {
		return errors.New("API 설정을 저장할 수 없습니다")
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(data)
	closeErr := file.Close()
	if writeErr != nil || closeErr != nil || os.Rename(file.Name(), path) != nil {
		return errors.New("API 설정을 저장할 수 없습니다")
	}
	return nil
}

// Check tests a registered operation and reports only connection or schema status.
func (a *API) Check(ctx context.Context, name string, args map[string]any) error {
	operation, ok := a.operation(name)
	if !ok {
		return errors.New("등록된 API 작업이 아닙니다")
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
		return apiOperation{}, errors.New("invalid canvas API operation name")
	}
	endpoint, err := url.Parse(config.URL)
	if err != nil || !allowedEndpoint(endpoint) || strings.ContainsAny(config.Bearer, "\r\n") {
		return apiOperation{}, fmt.Errorf("invalid endpoint or credential for operation %q", name)
	}
	seen := make(map[string]bool, len(config.Query))
	if len(config.Query) > apiMaxQueryFields {
		return apiOperation{}, fmt.Errorf("too many query parameters for operation %q", name)
	}
	fixed := endpoint.Query()
	for _, field := range config.Query {
		if !apiName.MatchString(field) || seen[field] || fixed.Has(field) {
			return apiOperation{}, fmt.Errorf("invalid query schema for operation %q", name)
		}
		seen[field] = true
	}
	if config.Result == nil {
		return apiOperation{}, fmt.Errorf("missing result schema for operation %q", name)
	}
	result, err := config.Result.Resolve(nil)
	if err != nil {
		return apiOperation{}, fmt.Errorf("invalid result schema for operation %q", name)
	}
	return apiOperation{endpoint, config.Query, result, config.Bearer}, nil
}

func allowedEndpoint(u *url.URL) bool {
	if u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return false
	}
	return u.Scheme == "https" || (u.Scheme == "http" && net.ParseIP(u.Hostname()).IsLoopback())
}

// Run starts one read request for the current revision of a card.
func (a *API) Run(ctx context.Context, call APICall) (json.RawMessage, error) {
	operation, ok := a.operation(call.Operation)
	if !ok {
		return nil, errors.New("등록된 API 작업이 아닙니다")
	}
	store, exited, err := a.stores.RunningStore(call.SessionID)
	if err != nil {
		return nil, errors.New("실행 중인 세션이 아닙니다")
	}
	card, changed, ok := store.Observe(call.SurfaceID, call.Revision)
	if !ok || !declaresAPI(card, call.Operation) {
		return nil, errors.New("현재 카드에서 허용되지 않은 API 작업입니다")
	}
	endpoint, err := operation.bind(call.Arguments)
	if err != nil {
		return nil, err
	}
	key := [2]string{call.SessionID, call.SurfaceID}
	if _, busy := a.pending.LoadOrStore(key, struct{}{}); busy {
		return nil, errors.New("이 카드의 API 요청이 이미 진행 중입니다")
	}
	defer a.pending.Delete(key)
	return a.read(ctx, operation, endpoint, exited, changed)
}

func (op apiOperation) bind(args map[string]any) (url.URL, error) {
	endpoint := *op.endpoint
	if args == nil || len(args) != len(op.query) {
		return url.URL{}, errors.New("API 요청 인자가 작업 정의와 다릅니다")
	}
	values := endpoint.Query()
	for _, field := range op.query {
		value, ok := args[field].(string)
		if !ok || len(value) > apiMaxArgBytes {
			return url.URL{}, fmt.Errorf("API 인자 %q는 %d바이트 이하의 문자열이어야 합니다", field, apiMaxArgBytes)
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
		return nil, errors.New("카드 또는 세션이 변경되었습니다")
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
		return nil, errors.New("카드 또는 세션이 변경되었습니다")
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
		return nil, errors.New("API 요청을 만들 수 없습니다")
	}
	if op.bearer != "" {
		req.Header.Set("Authorization", "Bearer "+op.bearer)
	}
	req.Header.Set("Accept", "application/json")
	response, err := a.client.Do(req)
	if err != nil {
		return nil, errors.New("API에 연결하지 못했거나 응답 시간이 초과되었습니다")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("API 조회 실패 (HTTP %d)", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, apiMaxBody+1))
	if err != nil || len(body) > apiMaxBody {
		return nil, errors.New("API 응답을 읽을 수 없거나 크기 제한을 초과했습니다")
	}
	var data any
	if json.Unmarshal(body, &data) != nil || op.result.Validate(data) != nil {
		return nil, errors.New("API 응답이 작업의 결과 형식과 다릅니다")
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
