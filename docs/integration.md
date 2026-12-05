# Frontend integration guide

## Ownership

Person 1 owns the React/TypeScript user interface, navigation, responsive layout, user interactions, theme preference, charts, 2D SVG digital-twin presentation and API client. Backend persistence, authentication enforcement, optimization and ML inference remain with Persons 2 and 3.

## Frontend structure

- `frontend/src/App.tsx` — route selection, application shell, workspace pages and interaction state.
- `frontend/src/services/api.ts` — REST adapter, seeded-data fallback and Socket.IO event subscription.
- `frontend/src/services/mockData.ts` — logically consistent demo records for local frontend work.
- `frontend/src/types/` — shared TypeScript types.
- `frontend/src/styles.css` — design tokens, responsive layout and light/dark themes.
- `frontend/src/digital-twin/` — reserved for extracting the SVG twin into a standalone component as the layout stabilizes.
- `frontend/src/components/`, `pages/`, `layouts/`, `hooks/` — intended boundaries for splitting the current integrated prototype into reusable modules.

## Run locally

1. Start the backend from `backend/` with `npm install` and `npm run dev`.
2. Start the frontend from `frontend/` with `npm install` and `npm run dev`.
3. Copy `.env.example` to `.env` if the API is not running on `http://localhost:5000`; set `VITE_API_URL` to the API origin, not an origin with `/api` appended.
4. Open the Vite URL, normally `http://localhost:5173`.

The demo sign-in is a frontend-only prototype gate, not production authentication. The selected light/dark theme is persisted in browser local storage.

## Important prototype limitations

- The starter backend currently uses in-memory data and has no Socket.IO server.
- The current backend does not persist container lifecycle updates or create dispatch records; those endpoints need to be agreed with Person 2.
- The allocation approval identifier mismatch is documented in `api-contracts.md` and should be corrected by Person 2.
- Digital twin geometry is schematic and not geographically accurate. Its purpose is to visualize shared operational state, not provide a surveyed port map.
- Demo trend values are illustrative. Replace them with measured event history before presenting them as actual performance results.
