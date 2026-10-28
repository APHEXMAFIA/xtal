import type { NextConfig } from 'next';
const nextConfig: NextConfig = {
 async headers() {
  return [{source:'/join',headers:[{key:'Referrer-Policy',value:'no-referrer'}]}];
 }
};
export default nextConfig;
