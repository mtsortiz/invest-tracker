// NextAuth route - temporarily disabled for build
// Will be re-enabled when Google OAuth credentials are configured
// import { handlers } from "@/auth";
// export const { GET, POST } = handlers;

export async function GET() {
  return new Response(JSON.stringify({ error: "Auth not configured" }), {
    status: 501,
  });
}

export async function POST() {
  return new Response(JSON.stringify({ error: "Auth not configured" }), {
    status: 501,
  });
}
