package session

import (
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
)

// ChoiceQuestion is one question displayed to the user.
type ChoiceQuestion struct {
	Question string         `json:"question"`
	Options  []ChoiceOption `json:"options"`
	Multiple bool           `json:"multiple"`
}

// ChoiceOption pairs the answer label with its description.
type ChoiceOption struct {
	Label       string `json:"label"`
	Description string `json:"description"`
}

func (r *statusReporter) offerQuestion(w http.ResponseWriter, req *http.Request, body []byte) {
	var hook struct {
		Tool  string          `json:"tool_name"`
		Input json.RawMessage `json:"tool_input"`
	}
	var input struct {
		Questions []struct {
			Question    string         `json:"question"`
			Options     []ChoiceOption `json:"options"`
			MultiSelect bool           `json:"multiSelect"` //nolint:tagliatelle // Claude wire field
		} `json:"questions"`
	}
	if json.Unmarshal(body, &hook) != nil || hook.Tool != "AskUserQuestion" ||
		json.Unmarshal(hook.Input, &input) != nil || len(input.Questions) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	questions := make([]ChoiceQuestion, 0, len(input.Questions))
	seen := make(map[string]bool, len(input.Questions))
	for _, q := range input.Questions {
		if q.Question == "" || seen[q.Question] || len(q.Options) < 2 {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		seen[q.Question] = true
		questions = append(questions, ChoiceQuestion{Question: q.Question, Options: q.Options, Multiple: q.MultiSelect})
	}
	r.permissions.wait(req.Context(), w, PermissionRequest{Tool: hook.Tool, Questions: questions}, permissionOffer{}, hook.Input)
}

func questionAnswer(item *pendingPermission, answers map[string][]string) (map[string]json.RawMessage, error) {
	invalid := errors.New("answers must match the current question choices")
	if item.questionInput == nil || len(answers) != len(item.request.Questions) {
		return nil, invalid
	}
	values := make(map[string]string, len(answers))
	for _, q := range item.request.Questions {
		picks := answers[q.Question]
		if len(picks) == 0 || !q.Multiple && len(picks) != 1 {
			return nil, invalid
		}
		seen := make(map[string]bool, len(picks))
		for _, pick := range picks {
			if pick == "" || seen[pick] || !slices.ContainsFunc(q.Options, func(o ChoiceOption) bool { return o.Label == pick }) {
				return nil, invalid
			}
			seen[pick] = true
		}
		values[q.Question] = strings.Join(picks, ", ")
	}
	var input map[string]json.RawMessage
	if err := json.Unmarshal(item.questionInput, &input); err != nil {
		return nil, invalid
	}
	encoded, err := json.Marshal(values)
	if err != nil {
		return nil, err
	}
	input["answers"] = encoded
	return input, nil
}

// AnswerQuestion returns the selected choices to Claude's question hook.
func (s *Session) AnswerQuestion(id string, answers map[string][]string) error {
	if len(answers) == 0 {
		return errors.New("answers are required")
	}
	return s.status.permissions.answer(id, answers)
}

// answer returns the selected choices to a pending question.
func (p *permissions) answer(id string, answers map[string][]string) error {
	return p.choose(id, func(item *pendingPermission) (permissionChoice, error) {
		input, err := questionAnswer(item, answers)
		return permissionChoice{behavior: decisionAllow, questionInput: input}, err
	})
}
