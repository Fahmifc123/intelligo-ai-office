import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { isPreviewMode, isPreviewPath } from './lib/preview';

// /approval/ (email token) and /api/telegram (webhook secret) carry their own credentials.
const PUBLIC_PATHS = [
  '/login',
  '/auth/',
  '/api/health',
  '/approval/',
  '/api/telegram',
  '/api/tebar/',
  '/api/fonnte/',
  '/api/cron/',
];

/** Refreshes the Supabase session cookie and sends signed-out visitors to /login. */
export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey || isPreviewMode()) return previewResponse(request, response);

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (toSet) => {
        for (const { name, value } of toSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
      },
    },
  });
  const { data } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;
  const isPublic = PUBLIC_PATHS.some((p) => path === p || path.startsWith(p));
  if (!data.user && !isPublic) {
    // API callers get a status code, not an HTML redirect.
    if (path.startsWith('/api/')) {
      return NextResponse.json({ error: 'Sesi tidak valid. Silakan masuk lagi.' }, { status: 401 });
    }
    const login = request.nextUrl.clone();
    login.pathname = '/login';
    login.search = '';
    return NextResponse.redirect(login);
  }
  return response;
}

/** Preview mode (no Supabase): only the demo office and the health check are served. */
function previewResponse(request: NextRequest, next: NextResponse): NextResponse {
  const path = request.nextUrl.pathname;
  if (isPreviewPath(path)) return next;
  if (path.startsWith('/api/')) {
    return NextResponse.json(
      { error: 'Mode pratinjau: database belum terhubung.' },
      { status: 503 },
    );
  }
  const home = request.nextUrl.clone();
  home.pathname = '/';
  home.search = '';
  return NextResponse.redirect(home);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
};
