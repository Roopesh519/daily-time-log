/** @type {import('next').NextConfig} */
const nextConfig = {
  // Environment variables are read at runtime by server code (from .env locally,
  // from the hosting provider in production). They are intentionally NOT listed
  // in an `env` block, which would inline secrets into the build output.
}

module.exports = nextConfig
