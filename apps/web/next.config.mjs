/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // A static site: hosted anywhere (Firebase Hosting, Vercel, Netlify) at no server cost.
  output: 'export',
  images: { unoptimized: true },
  trailingSlash: true,
};

export default nextConfig;
