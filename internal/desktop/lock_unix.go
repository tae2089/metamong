//go:build unix

package desktop

import (
	"errors"
	"os"
	"syscall"
)

// lockSupported reports that runs can tell a live run from an ended one.
const lockSupported = true

// tryLock takes an exclusive lock on f without waiting. It returns false
// when another open file holds the lock. The lock ends when f is closed.
func tryLock(f *os.File) (bool, error) {
	err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if errors.Is(err, syscall.EWOULDBLOCK) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}
