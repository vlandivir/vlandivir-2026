import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { readFile } from 'fs/promises';
import * as path from 'path';
import { runInNewContext } from 'vm';
import * as request from 'supertest';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { DiaryPagesController } from './diary-pages.controller';
import { MediaPagesController } from './media-pages.controller';

const owner = 'owner@example.test';
const anotherAdmin = 'admin@example.test';
const regularUser = 'user@example.test';

async function openSite(ownerEmail: string) {
  const config: Record<string, string> = {
    GOOGLE_CLIENT_ID: 'test-client',
    GOOGLE_CLIENT_SECRET: 'test-oauth-secret',
    SESSION_SECRET: 'test-session-secret',
    ALLOWED_GOOGLE_EMAILS: `${anotherAdmin},${owner}`,
    MEDIA_OWNER_EMAIL: ownerEmail,
  };
  const module = await Test.createTestingModule({
    controllers: [AuthController, DiaryPagesController, MediaPagesController],
    providers: [
      AuthService,
      {
        provide: ConfigService,
        useValue: { get: (key: string) => config[key] },
      },
    ],
  }).compile();
  const app = module.createNestApplication<NestExpressApplication>();
  app.useStaticAssets(path.resolve('web/home'), { prefix: '/home' });
  app.useStaticAssets(path.resolve('web/diary'), {
    prefix: '/diary',
    index: false,
    redirect: false,
  });
  await app.init();
  const auth = app.get(AuthService);
  return {
    app,
    http: request(app.getHttpServer()),
    cookie: (email: string) =>
      `${auth.sessionCookieName}=${auth.issueSessionToken({ email })}`,
  };
}

describe('Independent media section', () => {
  let site: Awaited<ReturnType<typeof openSite>>;

  beforeAll(async () => {
    site = await openSite(' Owner@Example.Test ');
  });

  afterAll(async () => site?.app.close());

  it('serves /media only to the owner and leaves Diary unchanged', async () => {
    const cookie = site.cookie(owner);
    const media = await site.http
      .get('/media')
      .set('Cookie', cookie)
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    expect(media.text).toContain('<h1>Медиаархив</h1>');
    expect(media.text).not.toContain('/diary');
    const diary = await site.http
      .get('/diary')
      .set('Cookie', cookie)
      .expect(200);
    expect(diary.text).not.toContain('href="/media"');
    await site.http
      .get('/diary/media')
      .set('Cookie', cookie)
      .expect('Location', '/diary')
      .expect(302);
  });

  it('redirects guests to Google and rejects direct access by non-owners', async () => {
    await site.http
      .get('/media')
      .set('Accept', 'text/html')
      .expect('Location', '/auth/google?redirect=%2Fmedia')
      .expect(302);
    await site.http.get('/media').set('x-note-api-key', 'test').expect(401);
    for (const email of [anotherAdmin, regularUser]) {
      await site.http
        .get('/media')
        .set('Cookie', site.cookie(email))
        .expect(403);
    }
    await site.http.get('/media/index.html').expect(404);
  });

  it.each([
    [owner, true, true],
    [anotherAdmin, true, false],
    [regularUser, false, false],
  ])(
    'only reveals the home shortcut for the owner (%s)',
    async (email, admin, allowed) => {
      const home = await site.http.get('/home/index.html').expect(200);
      expect(home.text).toContain('href="/media" data-media-owner-tool hidden');
      const me = await site.http
        .get('/auth/me')
        .set('Cookie', site.cookie(email))
        .expect('Cache-Control', 'private, no-store')
        .expect(200);
      expect(me.body).toMatchObject({
        isAdmin: admin,
        canAccessMedia: allowed,
      });

      const mediaLink = { hidden: true };
      const adminTools = { hidden: true };
      const script = await readFile(path.resolve('web/home/app.js'), 'utf8');
      runInNewContext(script, {
        fetch: async () => ({ ok: true, json: async () => me.body }),
        document: {
          querySelectorAll: (selector: string) =>
            selector === '[data-admin-tools]' ? [adminTools] : [mediaLink],
        },
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(mediaLink.hidden).toBe(!allowed);
      expect(adminTools.hidden).toBe(!admin);
    },
  );

  it('does not open the section when the owner is not configured', async () => {
    const disabled = await openSite('');
    try {
      const cookie = disabled.cookie(owner);
      const me = await disabled.http
        .get('/auth/me')
        .set('Cookie', cookie)
        .expect(200);
      expect(me.body.canAccessMedia).toBe(false);
      await disabled.http.get('/media').set('Cookie', cookie).expect(403);
    } finally {
      await disabled.app.close();
    }
  });
});
