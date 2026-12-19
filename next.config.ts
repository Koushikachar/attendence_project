import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader:false,
  async headers(){
    return [{source:'/:path*',headers:[
      {key:'X-Frame-Options',value:'DENY'},
      {key:'X-Content-Type-Options',value:'nosniff'},
      {key:'Referrer-Policy',value:'no-referrer'},
      {key:'Permissions-Policy',value:'camera=(self), geolocation=(self), microphone=()'},
      {key:'Content-Security-Policy',value:"frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"},
      ...(process.env.VERCEL?[{key:'Strict-Transport-Security',value:'max-age=31536000'}]:[])
    ]}];
  },
  devIndicators: false, serverExternalPackages: ['@electric-sql/pglite', 'pg'] };
export default config;
