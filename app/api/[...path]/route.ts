import { handle } from '../../../lib/api';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const run = async (req: Request, { params }: { params: Promise<{ path: string[] }> }) => handle(req, (await params).path.join('/'));
export const GET = run;
export const POST = run;
