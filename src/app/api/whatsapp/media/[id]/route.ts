import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { getUser } from '@/lib/auth';
import { db, schema } from '@/lib/db';
import { getFile, putFile, storageKey } from '@/lib/storage';
import { downloadMedia } from '@/lib/whatsapp';

// A photo, voice note or document a customer sent on WhatsApp. HQ only.
// Fetched from Meta the first time it is opened, then kept in our own storage (Meta deletes media after 30 days).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await getUser();
  if (!u || u.role !== 'HQ') return new NextResponse('Not found', { status: 404 });
  const { id } = await params;
  const [m] = await db.select().from(schema.waMessages).where(eq(schema.waMessages.id, decodeURIComponent(id)));
  if (!m?.mediaId) return new NextResponse('Not found', { status: 404 });
  const headers = (mime: string) => ({ 'Content-Type': mime, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `inline; filename="${(m.filename ?? 'whatsapp-file').replace(/"/g, '')}"` });
  if (m.storageKey) {
    const f = await getFile(m.storageKey);
    if ('url' in f) return NextResponse.redirect(f.url);
    return new NextResponse(new Uint8Array(f.data), { headers: headers(m.mediaMime ?? 'application/octet-stream') });
  }
  try {
    const { data, mime } = await downloadMedia(m.mediaId);
    const key = storageKey(`whatsapp/${m.waId}`, m.filename ?? `${m.id.slice(-12)}.${(mime.split('/')[1] ?? 'bin').split(';')[0]}`);
    await putFile(key, data, mime);
    await db.update(schema.waMessages).set({ storageKey: key, mediaMime: mime }).where(eq(schema.waMessages.id, m.id));
    return new NextResponse(new Uint8Array(data), { headers: headers(mime) });
  } catch (e) {
    return new NextResponse((e as Error).message, { status: 502 });
  }
}
