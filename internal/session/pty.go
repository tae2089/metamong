package session

import (
	"io"
	"os"
	"os/exec"

	"github.com/creack/pty"
)

// terminal is the PTY the agent runs in. It sits behind an interface so a
// platform other than macOS can bring its own (spec D7).
type terminal interface {
	io.ReadWriteCloser
	Resize(cols, rows uint16) error
}

// unixPTY is the creack/pty terminal.
type unixPTY struct{ *os.File }

// startPTY runs cmd in a new PTY of the given size. The agent gets a new
// session (Setsid), so its pid is also its process group id.
func startPTY(cmd *exec.Cmd, cols, rows uint16) (terminal, error) {
	f, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: cols, Rows: rows})
	if err != nil {
		return nil, err
	}
	return unixPTY{f}, nil
}

func (p unixPTY) Resize(cols, rows uint16) error {
	return pty.Setsize(p.File, &pty.Winsize{Cols: cols, Rows: rows})
}
