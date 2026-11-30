import workshop from './workshop-release-data.json';

export function GET() {
  return new Response(workshop.html, {
    headers: {
      'Cache-Control': 'no-cache',
      'Content-Security-Policy': workshop.contentSecurityPolicy,
      'Content-Type': 'text/html; charset=utf-8',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Workshop-Build': workshop.build,
    },
  });
}
