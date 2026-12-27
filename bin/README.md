# bin/

Optional native helpers the server shells out to. Nothing here is part of the
signed JS bundle — the server locates these at runtime.

## RAR support

`src/server/services/rar.ts` lists RAR5 archives in-process and needs an
`unrar`-compatible executable only to extract compressed entries or to read
archives with encrypted headers.

Lookup order:

1. `IPM_UNRAR_PATH` environment variable
2. `bin/win32/UnRAR.exe` (Windows) / `bin/linux/unrar` (Linux)
3. `bin/UnRAR.exe` / `bin/unrar`
4. `UnRAR.exe` / `unrar` / `rar` on `PATH`

### win32/UnRAR.exe

UnRAR 7.23 x64, redistributed unmodified under the UnRAR license in
`win32/UNRAR-LICENSE.txt` (freeware; the license only forbids using the source
to recreate RAR compression). Check the license before redistributing further.

### Linux

The Debian package should depend on `unrar-free` or `unrar` (non-free).
Without it, RAR listing still works for unencrypted archives and extraction
returns a clear error asking for `IPM_UNRAR_PATH`.
