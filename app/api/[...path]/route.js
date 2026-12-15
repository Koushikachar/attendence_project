import { handle } from '../../../lib/api.js';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const run = async (req, { params }) => handle(req, (await params).path.join('/'));
export const GET = run;
export const POST = run;
