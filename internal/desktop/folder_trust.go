package desktop

import (
	"errors"
	"log/slog"

	"github.com/doodlincorp/metamong/internal/claudetrust"
)

var (
	// ErrFolderTrustRequired means Claude Code does not trust the working
	// directory yet, so no session starts until the user trusts it (spec
	// §4.2.3).
	ErrFolderTrustRequired = errors.New("folder trust required")
	// ErrFolderTrustUnavailable means this run does not ask for folder
	// trust, so it cannot record it.
	ErrFolderTrustUnavailable = errors.New("folder trust unavailable")
)

// requireTrust returns ErrFolderTrustRequired when Claude does not trust the
// working directory. When the config cannot be read it lets the start go on,
// and Claude asks in its own terminal.
func (c *Controller) requireTrust() error {
	if c.trustFile == "" {
		return nil
	}
	ok, err := claudetrust.Trusted(c.trustFile, c.dir)
	if err != nil {
		slog.Warn("read Claude folder trust; Claude asks in its terminal", "err", err)
		return nil
	}
	if !ok {
		return ErrFolderTrustRequired
	}
	return nil
}

// TrustWorkFolder records in Claude's config that the working directory is
// trusted, for the sessions that start from now on.
func (s *SessionService) TrustWorkFolder() error {
	if s.c.trustFile == "" {
		return ErrFolderTrustUnavailable
	}
	return claudetrust.Trust(s.c.trustFile, s.c.dir)
}
