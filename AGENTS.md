# Agent Instructions

Raspberry Pi camera streaming server. Streams MJPEG video via HTTP, captures photos via Socket.IO.

## Key Constraints

- **Singleton camera**: Only one camera process can run at a time (hardware limitation)
- **Capture interrupts stream**: Camera must stop streaming to take a photo, then restarts
- **State in camera.ts**: All camera/client state managed via `getState()`, not scattered variables

## Code Style

- Minimal comments (code should be self-explanatory)
- Functions over classes
- Early returns for error handling
- Emoji prefixes in console logs (🎥 📸 📹 ✓ ❌ ⚠️)

## Workflow Rules

- **Do not commit** to git unless explicitly told to
- **Do not run the app** (`npm start` or `npm run dev`) unless explicitly told to
- **Build after changes**: Run `npm run build` to verify TypeScript compiles
- **Run tests** after changes if the project has test support
- **Update README.md** if changes make existing documentation outdated
- **Update tests** if code changes affect existing tests
