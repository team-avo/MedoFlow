const path = require('path')

/** @type {import('next').NextConfig} */
const nextConfig = {
  // pnpm workspace: dependencies live in the repo-root node_modules, so file
  // tracing (used by the Cloudflare/OpenNext build) must start from the root.
  outputFileTracingRoot: path.join(__dirname, '..'),
  async redirects() {
    return [
      // F2: one calendar route now serves every role (a doctor sees their own,
      // an admin every doctor's), so the provider-only path forwards to it.
      {
        source: '/dashboard/provider/calendar',
        destination: '/dashboard/calendar',
        permanent: false,
      },
      // CTO-02 removed the "Video Room" tab; CTO-37 moved the Google OAuth
      // callback to /dashboard/settings/integrations/callback/google-calendar,
      // so nothing arrives here any more and the redirect is unconditional.
      {
        source: '/dashboard/provider/meetings',
        destination: '/dashboard/appointments',
        permanent: false,
      },
      // Phase 2: killed /dashboard/patient/*, patients live on /account/*
      {
        source: '/dashboard/patient',
        destination: '/account',
        permanent: false,
      },
      {
        source: '/dashboard/patient/appointments',
        destination: '/account/appointments',
        permanent: false,
      },
      {
        source: '/dashboard/patient/appointments/:id',
        destination: '/account/appointments/:id',
        permanent: false,
      },
      {
        source: '/dashboard/patient/billing',
        destination: '/account/billing',
        permanent: false,
      },
      {
        source: '/dashboard/patient/waitlist',
        destination: '/account/appointments',
        permanent: false,
      },
      {
        source: '/dashboard/patient/consultation/:token',
        destination: '/consultation/:token',
        permanent: false,
      },
    ]
  },
}

module.exports = nextConfig
