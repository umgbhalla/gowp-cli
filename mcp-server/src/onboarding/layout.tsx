import type { Child } from "hono/jsx";

export interface AppLayoutProps {
  title: string;
  description?: string;
  children: Child;
}

export function AppLayout({ title, description, children }: AppLayoutProps) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        {description ? <meta name="description" content={description} /> : null}
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="stylesheet" href="/styles.css" />
      </head>
      <body>
        <div class="page-shell">
          <header class="site-header">
            <a href="/" class="brand-mark">GWS MCP</a>
            <nav class="site-nav">
              <a href="/app/connect-google">Connect Google</a>
              <a href="/app/choose-host">Choose host</a>
              <a href="/app">Admin console</a>
            </nav>
          </header>
          <main>{children}</main>
        </div>
      </body>
    </html>
  );
}
