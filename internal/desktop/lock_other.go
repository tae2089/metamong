//go:build !unix

package desktop

import "os"

// lockSupported is false, so runs never remove each other's folders.
const lockSupported = false

// tryLock always fails here, so runs never remove each other's folders.
func tryLock(*os.File) (bool, error) { return false, errLockUnsupported }
