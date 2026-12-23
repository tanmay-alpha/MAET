import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

// A side-effect import, not `?url`: TanStack Start links CSS imported by route chunks from
// the client build's manifest. A `?url` link took its hash from the server build's own copy
// of the CSS, which differs and is never served, so the first paint was unstyled.
import "../styles.css";
import { API_BASE_URL } from "@/lib/api-url";
import { DemoModeBanner } from "@/components/demo/demo-mode-banner";
import { clearQueriesOnSessionChange, consumeAuthRedirect } from "@/lib/auth-session";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist.
        </p>
        <Link
          to="/"
          className="mt-6 inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
        >
          Go home
        </Link>
      </div>
    </div>
  );
}

function ErrorComponent({ reset }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold">This page didn't load</h1>
        <p className="mt-2 text-sm text-muted-foreground">Something went wrong.</p>
        <div className="mt-6 flex justify-center gap-2">
          <button
            onClick={() => { router.invalidate(); reset(); }}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
          >
            Try again
          </button>
          <a href="/" className="rounded-md border border-input px-4 py-2 text-sm hover:bg-accent">Go home</a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      // TanStack Start emits inline hydration and route-manifest scripts. A nonce is not exposed by this version, so blocking inline scripts leaves client-only routes blank.
      // frame-ancestors, X-Frame-Options and X-Content-Type-Options are ignored in <meta>; they must be sent as HTTP response headers by the host.
      { httpEquiv: "Content-Security-Policy", content: `default-src 'self'; script-src 'self' 'unsafe-inline' https://s3.tradingview.com; frame-src https://*.tradingview.com https://www.tradingview-widget.com; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: https:; font-src 'self' https://fonts.gstatic.com; connect-src 'self' https: ${API_BASE_URL ? new URL(API_BASE_URL).origin : ""}; base-uri 'self'; form-action 'self'` },
      { title: "MAET — Indian market research and paper trading" },
      { name: "description", content: "MAET provides delayed Indian equity quotes, historical backtests, screeners, and server-side paper trading for signed-in users." },
      { property: "og:title", content: "MAET — Indian market research terminal" },
      { property: "og:description", content: "Delayed quotes, real historical candles, deterministic backtests, and paper execution." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "icon", href: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%2311161f'/%3E%3Cpath d='M5 25l7-15 6 8 9-13M22 5h5v6' fill='none' stroke='%236ee7b7' stroke-width='3'/%3E%3C/svg%3E" },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&family=Instrument+Serif:ital@0;1&display=swap" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <HeadContent />
        <script dangerouslySetInnerHTML={{ __html: `(function(){try{var s=JSON.parse(localStorage.getItem("maet.settings")||"null");var t=s&&s.appearance&&s.appearance.theme;var d=t==="dark"||(t!=="light"&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d);document.documentElement.classList.toggle("light",!d);document.documentElement.style.colorScheme=d?"dark":"light"}catch(e){}})();` }} />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();
  // Sign-out (here or in another tab) or a different user must not leave the last
  // account's cached data on screen.
  useEffect(() => clearQueriesOnSessionChange(queryClient), [queryClient]);
  // An email link (sign-up confirmation, magic link, password reset) lands with the session,
  // or an error, in the URL fragment: store it, strip it, send failures to /login with the
  // reason's code and reset links to /login to choose a new password.
  useEffect(() => {
    void consumeAuthRedirect((pathAndSearch) => router.history.replace(pathAndSearch)).then((outcome) => {
      if (outcome.kind === "error") void router.navigate({ to: "/login", search: { authError: outcome.code } });
      if (outcome.kind === "password-recovery") void router.navigate({ to: "/login", search: { setPassword: "1" } });
    });
  }, [router]);
  return (
    <QueryClientProvider client={queryClient}>
      <DemoModeBanner />
      <Outlet />
    </QueryClientProvider>
  );
}
