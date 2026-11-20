// Package uierr marks errors that binding calls return to the user with a
// stable code. The frontend picks the text for the code in the UI language
// (spec §4.14); the English message is for logs only.
package uierr

import (
	"encoding/json"
	"errors"
	"maps"
)

// CodeNotRunning is the code for a call that needs a running session. More
// than one package returns it, so it is defined once here.
const CodeNotRunning = "not_running"

// Error is an error the frontend shows by its code.
type Error struct {
	code    string
	message string
	params  map[string]any
}

// New returns an error with the frontend code and an English message.
func New(code, message string) *Error {
	return &Error{code: code, message: message}
}

// Error returns the English message.
func (e *Error) Error() string { return e.message }

// Code returns the frontend code.
func (e *Error) Code() string { return e.code }

// With returns a copy of e that also carries a value the frontend puts in its
// text. The key must not be "code".
func (e *Error) With(key string, value any) *Error {
	params := maps.Clone(e.params)
	if params == nil {
		params = make(map[string]any, 1)
	}
	params[key] = value
	return &Error{code: e.code, message: e.message, params: params}
}

// Cause returns the JSON the frontend reads as the rejected Promise's cause:
// {"code": ..., plus the values}. It returns nil when err holds no *Error.
func Cause(err error) []byte {
	var e *Error
	if !errors.As(err, &e) {
		return nil
	}
	return CodeCause(e.code, e.params)
}

// CodeCause returns the cause JSON for code and values.
func CodeCause(code string, params map[string]any) []byte {
	cause := make(map[string]any, len(params)+1)
	maps.Copy(cause, params)
	cause["code"] = code
	b, err := json.Marshal(cause)
	if err != nil {
		b, _ = json.Marshal(map[string]string{"code": code})
	}
	return b
}
