# Project memory

## Product intent & audience

- Web app with weather features (live weather/radar data from NOAA and ECCC) plus user accounts via Firebase (Google sign-in, Firestore). Audience not yet specified in detail.

## Brand personality & voice

- Not yet established.

## Visual design & UX direction

- No visual/UX specifics observed yet.

## Decisions, constraints & rationale

- Architecture: Vite + React (vite-react framework), but served through a custom Express server (`server.ts`) wrapping Vite in middleware mode rather than a plain Vite dev server. Keep this setup in mind when debugging preview/startup issues.
- Server startup includes preparing weather-data modules; it is heavier than a default dev server, so preview may take longer to boot.
- External dependencies: Firebase auth/Firestore and NOAA/ECCC weather feeds — outbound network access is required; blocked external requests can degrade the preview.
- Production build was verified to complete successfully; app modules, entry, and homepage all serve without transform/runtime errors.

## Open questions & assumptions

- A blank preview was reported; verified server, modules, and build are healthy, so cause was assumed to be preview/sandbox-side (stale session, slow boot, blocked outbound requests). Unresolved — awaiting user's symptom details (white screen vs. spinner vs. error).
- Product scope, target users, and design direction not yet defined.