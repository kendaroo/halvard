# React Router web app

Kind: frontend

## Summary

TypeScript web apps on React Router 7 in framework mode with Vite, either prerendered to static files or served by Node with their own data. These are proposed defaults taken from three existing marketing sites built this way and awaiting team review.

## Architecture

- React Router framework mode. Routes are declared in `app/routes.ts`, and each route module in `app/routes/` owns its `loader`, `action`, `meta` and default component.
- Rendering is an open choice. A static app sets `ssr: false` with an explicit `prerender` list, and a check fails the build when a route is missing from it. A server app runs `react-router-serve` on Node.
- Shared UI lives in `app/components/` and is not tied to a route. Server-only code lives in files named `*.server.ts` so it never reaches the browser bundle.
- Dependency direction: routes import components and `app/lib/`, components import `app/lib/`, and `app/lib/` imports neither.
- Configuration and placeholder values are read in one place, `app/config.ts`. Secrets are read only in `*.server.ts` files from `process.env` and are validated at startup.
- Colours and spacing are CSS custom properties in `app/styles/tokens.css`; no other file holds a colour literal.
- No UI framework or component library beyond React; plain CSS per component or route.

## Libraries

- React 19 and React Router 7 (`react-router`, `@react-router/dev`, and `@react-router/node` for a server app).
- Vite: dev server and build.
- TypeScript in strict mode, with `react-router typegen` for route types.
- Zod: validates form data in actions and environment variables at startup.
- Vitest with jsdom and Testing Library for unit and component tests.
- ESLint flat config with `typescript-eslint` and `eslint-plugin-react-hooks`; Prettier owns formatting.

## Data

- Server data is read in route `loader`s and changed in route `action`s. Components get it through `useLoaderData` and submit through `<Form>` or `useFetcher`, never by calling `fetch` themselves.
- Component state stays in the component. There is no global client store.
- A server app's database is an open choice. Its queries live only in `app/lib/*.server.ts`, migrations are forward-only files in `migrations/`, and tables and columns are `snake_case`.
- A static app has no database. Its content is typed TypeScript modules in `app/content/` or MDX files.

## Messaging

None.

## Errors

- An action returns field errors as data with a 400 status, and the form renders them next to their fields. Unexpected errors are thrown.
- Every route that can fail has an `ErrorBoundary`, and `app/root.tsx` has one for everything else. A missing record throws a 404 `Response`.
- Error responses and logs never include secrets or stack traces.

## Naming

- Components and their files are PascalCase (`ContactForm.tsx`). Route modules are kebab-case, named after the URL (`app/routes/order-detail.tsx`).
- Hooks are `useX` in `useX.ts`. Server-only modules end in `.server.ts`.
- Tests sit next to the source as `X.test.ts` or `X.test.tsx`.

## Testing

- Vitest with jsdom for components, querying by role, label or text through Testing Library. No snapshot tests.
- Loaders and actions are tested as plain functions with a `Request`, against a test database for a server app.
- A test that changes a page checks it at phone width (390 px) when layout is part of the change.

## Gate

- typecheck: npm run typecheck
- lint: npm run lint
- format: npm run format:check
- test: npm run test
- build: npm run build

## Open choices

- rendering: static prerender, server on Node (default static prerender)
- database: none, Postgres, SQLite (default none)
- content: TypeScript modules, MDX (default TypeScript modules)

## Concerns

- architecture (always-on): every change; route modules, the `*.server.ts` boundary, `app/config.ts` and the tokens rule.
- routes (on-demand): adding or changing routes, loaders, actions, meta and the prerender list.
- components (on-demand): creating or changing React components and their styles.
- data (on-demand): database queries, migrations and server-only modules.
- testing (on-demand): component, loader and action tests.
