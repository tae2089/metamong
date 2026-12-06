// Package mod implements Declarative Mods: reusable A2UI or Vega-Lite
// surfaces backed by user-registered read-only Canvas API operations that
// refresh on a backend schedule without executing code.
package mod

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/tae2089/metamong/internal/surface"
)

// DefaultA2UIDataPath is the updateDataModel path used when a mod omits data_path.
const DefaultA2UIDataPath = "/mod/data"

// InjectData merges a fetched API result into a declarative A2UI or Vega-Lite
// template and returns the resulting surface payload JSON.
func InjectData(kind surface.Kind, surfaceID string, template json.RawMessage, dataPath string, result any) (json.RawMessage, error) {
	switch kind {
	case surface.KindVegaLite:
		return injectVegaLite(template, dataPath, result)
	case surface.KindA2UI:
		return injectA2UI(surfaceID, template, dataPath, result)
	default:
		return nil, fmt.Errorf("unsupported mod kind: %q", kind)
	}
}

func injectVegaLite(template json.RawMessage, dataPath string, result any) (json.RawMessage, error) {
	var spec map[string]any
	if err := json.Unmarshal(template, &spec); err != nil {
		return nil, fmt.Errorf("decode vega-lite template: %w", err)
	}
	if spec == nil {
		return nil, fmt.Errorf("vega-lite template must be a JSON object")
	}
	values := extractValues(result, dataPath)
	spec["data"] = map[string]any{"values": values}
	b, err := json.Marshal(spec)
	if err != nil {
		return nil, fmt.Errorf("encode vega-lite spec: %w", err)
	}
	return b, nil
}

func extractValues(result any, dataPath string) any {
	val := result
	if dataPath != "" {
		for part := range strings.SplitSeq(strings.TrimPrefix(dataPath, "/"), ".") {
			if part == "" {
				continue
			}
			m, ok := val.(map[string]any)
			if !ok {
				break
			}
			next, exists := m[part]
			if !exists {
				break
			}
			val = next
		}
	}
	if arr, ok := val.([]any); ok {
		return arr
	}
	if val == nil {
		return []any{}
	}
	return []any{val}
}

func injectA2UI(surfaceID string, template json.RawMessage, dataPath string, result any) (json.RawMessage, error) {
	var messages []map[string]any
	if err := json.Unmarshal(template, &messages); err != nil {
		return nil, fmt.Errorf("decode a2ui template: %w", err)
	}
	if len(messages) == 0 {
		return nil, fmt.Errorf("a2ui template must be a non-empty array")
	}
	for _, msg := range messages {
		for _, key := range []string{"createSurface", "updateComponents", "updateDataModel", "deleteSurface"} {
			if sub, ok := msg[key].(map[string]any); ok {
				sub["surfaceId"] = surfaceID
			}
		}
	}
	path := strings.TrimSpace(dataPath)
	if path == "" {
		path = DefaultA2UIDataPath
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	messages = append(messages, map[string]any{
		"version": "1.0",
		"updateDataModel": map[string]any{
			"surfaceId": surfaceID,
			"path":      path,
			"value":     result,
		},
	})
	b, err := json.Marshal(messages)
	if err != nil {
		return nil, fmt.Errorf("encode a2ui payload: %w", err)
	}
	return b, nil
}
