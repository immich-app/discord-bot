import { Kysely, sql } from 'kysely';
import { GithubItemKind } from 'src/constants';
import { DatabaseRepository } from 'src/repositories/database.repository';
import { Database, NewPayment } from 'src/schema';
import * as expanders from 'src/schema/migrations/1790263846796-ZulipExpanders';
import * as groups from 'src/schema/migrations/1790852102345-ZulipExpanderGroups';
import * as emotePadded from 'src/schema/migrations/1791227811814-ZulipEmotePadded';
import * as recheckEmotes from 'src/schema/migrations/1791240072190-RecheckZulipEmotes';
import * as dmExpanders from 'src/schema/migrations/1791302531964-ZulipDmExpanders';
import * as githubItems from 'src/schema/migrations/1791390966853-GithubItems';
import * as removeExpanderDefaults from 'src/schema/migrations/1791396489732-RemoveExpanderDefaults';
import * as stickers from 'src/schema/migrations/1791533816065-ZulipStickers';
import * as paymentQuantity from 'src/schema/migrations/1795000271557-PaymentQuantity';
import { afterAll, beforeEach, describe, expect, it, vitest } from 'vitest';

const uri = process.env.TEST_DB_URL;

vitest.mock('src/config', () => ({ getConfig: () => ({ database: { uri: process.env.TEST_DB_URL } }) }));

const CHANNEL = '100000000000000001';
const OTHER_CHANNEL = '100000000000000002';

// Needs a database migrated to the latest schema; its mirror_link, mirror_identity, pull_request, pull_request_expansion, github_item, zulip_expander*, zulip_dm_expander*, zulip_emote, zulip_command_bot, zulip_sticker and payment rows are deleted.
describe.skipIf(!uri)(DatabaseRepository.name, () => {
  const sut = new DatabaseRepository();
  const db = (sut as unknown as { db: Kysely<Database> }).db;

  beforeEach(async () => {
    await db.deleteFrom('mirror_link').execute();
    await db.deleteFrom('mirror_identity').execute();
    await db.deleteFrom('pull_request').execute();
    await db.deleteFrom('pull_request_expansion').execute();
    await db.deleteFrom('github_item').execute();
    await db.deleteFrom('zulip_emote').execute();
    await db.deleteFrom('zulip_expander').execute();
    await db.deleteFrom('zulip_dm_expander').execute();
    await db.deleteFrom('zulip_expander_group').execute();
    await db.deleteFrom('zulip_command_bot').execute();
    await db.deleteFrom('zulip_sticker').execute();
    await db.deleteFrom('payment').execute();
  });

  afterAll(async () => {
    await db.destroy();
  });

  describe('mirror links', () => {
    it('should create, list and remove a link', async () => {
      const created = await sut.createMirrorLink({
        discordChannelId: CHANNEL,
        zulipStreamId: 120,
        kind: 'text',
        mainTopic: '#dev',
        createdBy: 'Alex (Discord user 1)',
      });

      expect(created).toMatchObject({ discordChannelId: CHANNEL, discordAnnouncementId: null });
      expect(created.createdAt).toBeInstanceOf(Date);
      expect(await sut.getMirrorLinks()).toEqual([created]);

      await sut.setMirrorLinkAnnouncement(CHANNEL, '900000000000000001');
      const removed = await sut.removeMirrorLink(CHANNEL);
      expect(removed).toEqual({ ...created, discordAnnouncementId: '900000000000000001' });
      expect(await sut.removeMirrorLink(CHANNEL)).toBeUndefined();
      expect(await sut.getMirrorLinks()).toEqual([]);
    });

    it('should refuse a second link of the same channel or stream', async () => {
      const link = { zulipStreamId: 120, kind: 'forum' as const, mainTopic: null, createdBy: 'Alex' };
      await sut.createMirrorLink({ ...link, discordChannelId: CHANNEL });

      await expect(sut.createMirrorLink({ ...link, discordChannelId: OTHER_CHANNEL })).rejects.toThrow(
        'mirror_link_zulipStreamId_uq',
      );
      await expect(sut.createMirrorLink({ ...link, discordChannelId: CHANNEL, zulipStreamId: 121 })).rejects.toThrow(
        'mirror_link_pkey',
      );
    });
  });

  describe('mirror identities', () => {
    it('should replace what either user had linked before', async () => {
      expect(await sut.setMirrorIdentity(12, '400000000000000012')).toEqual([]);
      await sut.setMirrorIdentity(13, '400000000000000013');

      const replaced = await sut.setMirrorIdentity(12, '400000000000000013');

      expect(replaced.map(({ zulipUserId }) => zulipUserId).sort()).toEqual([12, 13]);
      expect(await sut.getMirrorIdentities()).toEqual([
        expect.objectContaining({ zulipUserId: 12, discordUserId: '400000000000000013' }),
      ]);
    });

    it('should remove an identity by either side', async () => {
      await sut.setMirrorIdentity(12, '400000000000000012');
      await sut.setMirrorIdentity(13, '400000000000000013');

      expect(await sut.removeMirrorIdentity({ zulipUserId: 12 })).toMatchObject({
        discordUserId: '400000000000000012',
      });
      expect(await sut.removeMirrorIdentity({ discordUserId: '400000000000000013' })).toMatchObject({
        zulipUserId: 13,
      });
      expect(await sut.removeMirrorIdentity({ zulipUserId: 12 })).toBeUndefined();
      expect(await sut.getMirrorIdentities()).toEqual([]);
    });
  });

  describe('zulip expanders', () => {
    const streams = (rows: { streamId: number }[]) => rows.map(({ streamId }) => streamId);
    const group = (name: string, repositories = ['immich-app/immich']) =>
      sut.createZulipExpanderGroup({ name, repositories, createdBy: 'Alice' });

    it('should seed GitHub expansion of immich-app/immich in the Immich stream and every immich team stream', async () => {
      const rolledBack = new Error('rolled back');
      await expect(
        db.transaction().execute(async (trx) => {
          await removeExpanderDefaults.down(trx);
          await dmExpanders.down(trx);
          await groups.down(trx);
          await expanders.down(trx);
          await expanders.up(trx);
          await groups.up(trx);
          await dmExpanders.up(trx);
          await removeExpanderDefaults.up(trx);
          const rows = await trx.selectFrom('zulip_expander').selectAll().orderBy('streamId').execute();
          expect(streams(rows)).toEqual([54, 107, 108, 109, 110, 111, 112, 113]);
          expect(new Set(rows.map(({ groupName }) => groupName))).toEqual(new Set(['immich']));
          expect(await trx.selectFrom('zulip_expander_group').selectAll().execute()).toEqual([
            {
              name: 'immich',
              repositories: ['immich-app/immich'],
              createdBy: 'migration',
              createdAt: expect.any(Date),
            },
          ]);
          throw rolledBack;
        }),
      ).rejects.toBe(rolledBack);
    });

    it('should keep one group per stream when the group migration is reverted', async () => {
      const rolledBack = new Error('rolled back');
      await expect(
        db.transaction().execute(async (trx) => {
          await group('immich');
          await group('fhs', ['futo-org/fhs-core']);
          await trx
            .insertInto('zulip_expander')
            .values([
              { streamId: 54, groupName: 'immich', createdBy: 'Alice', createdAt: new Date(1000) },
              { streamId: 54, groupName: 'fhs', createdBy: 'Alice', createdAt: new Date(2000) },
            ])
            .execute();
          await removeExpanderDefaults.down(trx);
          await dmExpanders.down(trx);
          await groups.down(trx);
          expect(await sql`SELECT "streamId" FROM "zulip_expander"`.execute(trx)).toMatchObject({
            rows: [{ streamId: 54 }],
          });
          throw rolledBack;
        }),
      ).rejects.toBe(rolledBack);
    });

    it('should bring the thresholds back, immich at 1000, and the default tables empty when the removal is reverted', async () => {
      await group('immich');
      await group('fhs', ['futo-org/fhs-core']);
      await sut.addZulipExpander(120, 'fhs', 'Alice');
      const exists = async (trx: Kysely<Database>, table: string) =>
        (await sql<{ found: string | null }>`SELECT to_regclass(${table}) AS "found"`.execute(trx)).rows[0].found !==
        null;
      const rolledBack = new Error('rolled back');

      await expect(
        db.transaction().execute(async (trx) => {
          await removeExpanderDefaults.down(trx);
          expect(
            await sql`SELECT "name", "threshold" FROM "zulip_expander_group" ORDER BY "name"`.execute(trx),
          ).toMatchObject({
            rows: [
              { name: 'fhs', threshold: 0 },
              { name: 'immich', threshold: 1000 },
            ],
          });
          expect(await sql`SELECT * FROM "zulip_expander_default"`.execute(trx)).toMatchObject({ rows: [] });
          expect(await sql`SELECT * FROM "zulip_dm_expander_default"`.execute(trx)).toMatchObject({ rows: [] });
          await sql`INSERT INTO "zulip_expander_default" ("streamId", "repository", "createdBy")
VALUES (120, 'futo-org/fhs-core', 'Alice')`.execute(trx);
          await sql`INSERT INTO "zulip_dm_expander_default" ("conversation", "repository", "createdBy")
VALUES ('7,12', 'futo-org/fhs-core', 'Alice')`.execute(trx);

          await removeExpanderDefaults.up(trx);
          expect(await exists(trx, 'zulip_expander_default')).toBe(false);
          expect(await exists(trx, 'zulip_dm_expander_default')).toBe(false);
          expect(await trx.selectFrom('zulip_expander_group').select('name').orderBy('name').execute()).toEqual([
            { name: 'fhs' },
            { name: 'immich' },
          ]);
          expect(await trx.selectFrom('zulip_expander').select('groupName').execute()).toEqual([{ groupName: 'fhs' }]);
          throw rolledBack;
        }),
      ).rejects.toBe(rolledBack);
      expect(await exists(db, 'zulip_expander_default')).toBe(false);
    });

    it('should create a group once and list the groups by name', async () => {
      expect(await group('immich')).toBe(true);
      expect(await group('immich', ['futo-org/fhs-core'])).toBe(false);
      expect(await group('fhs', ['futo-org/fhs-core', 'futo-org/grayjay'])).toBe(true);

      expect(await sut.getZulipExpanderGroups()).toEqual([
        {
          name: 'fhs',
          repositories: ['futo-org/fhs-core', 'futo-org/grayjay'],
          createdBy: 'Alice',
          createdAt: expect.any(Date),
        },
        {
          name: 'immich',
          repositories: ['immich-app/immich'],
          createdBy: 'Alice',
          createdAt: expect.any(Date),
        },
      ]);
    });

    it('should update a group, and resolve to whether there was one', async () => {
      await group('fhs', ['futo-org/fhs-core']);

      expect(await sut.updateZulipExpanderGroup('fhs', { repositories: ['futo-org/grayjay'] })).toBe(true);
      expect(await sut.updateZulipExpanderGroup('nope', { repositories: ['futo-org/grayjay'] })).toBe(false);
      expect(await sut.getZulipExpanderGroups()).toMatchObject([{ name: 'fhs', repositories: ['futo-org/grayjay'] }]);
    });

    it('should turn a group on in a stream once, and list by stream then by when it was turned on', async () => {
      await group('immich');
      await group('fhs', ['futo-org/fhs-core']);

      expect(await sut.addZulipExpander(120, 'immich', 'Alice on Zulip (user 12)')).toBe(true);
      expect(await sut.addZulipExpander(120, 'immich', 'Bob on Zulip (user 13)')).toBe(false);
      expect(await sut.addZulipExpander(120, 'fhs', 'Bob on Zulip (user 13)')).toBe(true);
      expect(await sut.addZulipExpander(54, 'fhs', 'Bob on Zulip (user 13)')).toBe(true);

      expect(await sut.getZulipExpanders()).toEqual([
        { streamId: 54, groupName: 'fhs', createdBy: 'Bob on Zulip (user 13)', createdAt: expect.any(Date) },
        { streamId: 120, groupName: 'immich', createdBy: 'Alice on Zulip (user 12)', createdAt: expect.any(Date) },
        { streamId: 120, groupName: 'fhs', createdBy: 'Bob on Zulip (user 13)', createdAt: expect.any(Date) },
      ]);
    });

    it('should refuse turning on a group that does not exist', async () => {
      await expect(sut.addZulipExpander(120, 'nope', 'Alice')).rejects.toThrow('zulip_expander_groupName_fkey');
    });

    it('should turn off one group or every group of a stream', async () => {
      await group('immich');
      await group('fhs', ['futo-org/fhs-core']);
      await sut.addZulipExpander(120, 'immich', 'Alice');
      await sut.addZulipExpander(120, 'fhs', 'Alice');
      await sut.addZulipExpander(121, 'immich', 'Alice');
      await sut.addZulipExpander(121, 'fhs', 'Alice');

      expect(await sut.removeZulipExpander(120, 'fhs')).toEqual(['fhs']);
      expect(await sut.removeZulipExpander(120, 'fhs')).toEqual([]);
      expect((await sut.removeZulipExpander(121)).sort()).toEqual(['fhs', 'immich']);

      expect(await sut.getZulipExpanders()).toMatchObject([{ streamId: 120, groupName: 'immich' }]);
    });

    it('should delete a group and turn it off everywhere', async () => {
      await group('immich');
      await group('fhs', ['futo-org/fhs-core']);
      await sut.addZulipExpander(120, 'fhs', 'Alice');
      await sut.addZulipExpander(121, 'fhs', 'Alice');
      await sut.addZulipExpander(121, 'immich', 'Alice');

      expect(await sut.removeZulipExpanderGroup('fhs')).toBe(true);
      expect(await sut.removeZulipExpanderGroup('fhs')).toBe(false);

      expect(await sut.getZulipExpanders()).toMatchObject([{ streamId: 121, groupName: 'immich' }]);
      expect(await sut.getZulipExpanderGroups()).toMatchObject([{ name: 'immich' }]);
    });

    describe('in direct message conversations', () => {
      const DM = '7,12';
      const OTHER_DM = '7,12,13';
      const conversations = (rows: { conversation: string }[]) => rows.map(({ conversation }) => conversation);

      it('should turn a group on in a conversation once, and list by conversation then by when it was turned on', async () => {
        await group('immich');
        await group('fhs', ['futo-org/fhs-core']);

        expect(await sut.addZulipDmExpander(OTHER_DM, 'fhs', 'Alice')).toBe(true);
        expect(await sut.addZulipDmExpander(DM, 'immich', 'Alice')).toBe(true);
        expect(await sut.addZulipDmExpander(DM, 'immich', 'Bob')).toBe(false);
        expect(await sut.addZulipDmExpander(DM, 'fhs', 'Alice')).toBe(true);

        expect(
          (await sut.getZulipDmExpanders()).map(({ conversation, groupName }) => `${conversation}:${groupName}`),
        ).toEqual([`${DM}:immich`, `${DM}:fhs`, `${OTHER_DM}:fhs`]);
        expect(await sut.getZulipExpanders()).toEqual([]);
      });

      it('should turn off one group or every group of a conversation', async () => {
        await group('immich');
        await group('fhs', ['futo-org/fhs-core']);
        await sut.addZulipDmExpander(DM, 'immich', 'Alice');
        await sut.addZulipDmExpander(DM, 'fhs', 'Alice');
        await sut.addZulipDmExpander(OTHER_DM, 'fhs', 'Alice');

        expect(await sut.removeZulipDmExpander(DM, 'fhs')).toEqual(['fhs']);
        expect(await sut.removeZulipDmExpander(DM, 'fhs')).toEqual([]);
        expect(await sut.removeZulipDmExpander(DM)).toEqual(['immich']);

        expect(conversations(await sut.getZulipDmExpanders())).toEqual([OTHER_DM]);
      });

      it('should turn a deleted group off in conversations', async () => {
        await group('immich');
        await group('fhs', ['futo-org/fhs-core']);
        await sut.addZulipDmExpander(DM, 'fhs', 'Alice');
        await sut.addZulipDmExpander(OTHER_DM, 'fhs', 'Alice');
        await sut.addZulipDmExpander(OTHER_DM, 'immich', 'Alice');

        expect(await sut.removeZulipExpanderGroup('fhs')).toBe(true);

        expect(await sut.getZulipDmExpanders()).toMatchObject([{ conversation: OTHER_DM, groupName: 'immich' }]);
      });

      it('should refuse turning on a group that does not exist', async () => {
        await expect(sut.addZulipDmExpander(DM, 'nope', 'Alice')).rejects.toThrow('zulip_dm_expander_groupName_fkey');
      });
    });
  });

  it('should list the recent rows of a channel and its threads, newest first, without deleted ones', async () => {
    const row = (discordMessageId: string, overrides: Record<string, unknown> = {}) => ({
      discordMessageId,
      conversationId: null,
      origin: 'discord' as const,
      discordChannelId: CHANNEL,
      discordThreadId: null,
      discordWebhookId: null,
      discordAuthorId: null,
      zulipMessageId: Number(discordMessageId.slice(-4)),
      zulipStreamId: 120,
      zulipSenderId: null,
      sourceHash: 'hash',
      zulipHeader: null,
      zulipAttachments: null,
      ...overrides,
    });
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
    await sut.createMirrorMessages([
      row('900000000000000001', { createdAt: hoursAgo(30) }),
      row('900000000000000002', { createdAt: hoursAgo(3) }),
      row('900000000000000003', { createdAt: hoursAgo(2), discordThreadId: '200000000000000001' }),
      row('900000000000000004', { createdAt: hoursAgo(1) }),
      row('900000000000000005', { createdAt: hoursAgo(1), discordChannelId: OTHER_CHANNEL }),
    ]);
    await sut.markMirrorMessagesDeleted(['900000000000000004']);

    try {
      const recent = await sut.getRecentMirrorMessages(CHANNEL, hoursAgo(24), 10);
      expect(recent.map(({ discordMessageId }) => discordMessageId)).toEqual([
        '900000000000000003',
        '900000000000000002',
      ]);
      expect(await sut.getRecentMirrorMessages(CHANNEL, hoursAgo(24), 1)).toHaveLength(1);
    } finally {
      await sql`DELETE FROM "mirror_message" WHERE "discordMessageId" LIKE '9000000000000000%'`.execute(db);
    }
  });

  it('should keep the conversations of a channel when its link is removed', async () => {
    await sut.createMirrorLink({
      discordChannelId: CHANNEL,
      zulipStreamId: 120,
      kind: 'text',
      mainTopic: '#dev',
      createdBy: 'Alex',
    });
    const conversation = await sut.createMirrorConversation({
      discordChannelId: CHANNEL,
      discordThreadId: null,
      zulipStreamId: 120,
      zulipTopic: '#dev',
      zulipTopicKey: '#dev',
      zulipAnchorMessageId: null,
    });

    await sut.removeMirrorLink(CHANNEL);

    expect(await sut.getMirrorConversationByDiscord(CHANNEL, null)).toEqual(conversation);
    await sql`DELETE FROM "mirror_conversation" WHERE "id" = ${conversation.id}`.execute(db);
  });

  describe('payments', () => {
    it('should record a payment once, and update it only until it succeeds', async () => {
      const payment = (status: string) =>
        sut.createPayment({
          event_id: 'pi_duplicate',
          id: 'pi_duplicate',
          amount: 10_000,
          currency: 'usd',
          status,
          description: 'immich-server',
          created: 1_767_225_600,
          livemode: false,
          quantity: 1,
          data: JSON.stringify({ status }),
        });
      const status = () =>
        db.selectFrom('payment').select('status').where('event_id', '=', 'pi_duplicate').executeTakeFirstOrThrow();
      await db.deleteFrom('payment').where('event_id', '=', 'pi_duplicate').execute();

      expect(await payment('processing')).toBe(true);
      expect(await payment('succeeded')).toBe(true);
      expect(await payment('succeeded')).toBe(false);
      expect(await payment('processing')).toBe(false);
      expect(await status()).toEqual({ status: 'succeeded' });
    });
  });

  describe('pull requests', () => {
    it('should find the pull request of a number updated last in the organization alone', async () => {
      const pullRequest = (nodeId: string, organization: string, repository: string, updatedAt: string) =>
        sut.upsertPullRequest({ nodeId, organization, repository, number: 4242, updatedAt: new Date(updatedAt) });
      await pullRequest('PR_immich_older', 'immich-app', 'immich', '2026-10-01');
      await pullRequest('PR_immich_newer', 'immich-app', 'static-pages', '2026-10-03');
      await pullRequest('PR_futo', 'futo-org', 'grayjay', '2026-10-05');

      expect(await sut.getLatestPullRequestByNumber(4242, 'immich-app')).toMatchObject({ nodeId: 'PR_immich_newer' });
      expect(await sut.getLatestPullRequestByNumber(4242, 'futo-org')).toMatchObject({ nodeId: 'PR_futo' });
      expect(await sut.getLatestPullRequestByNumber(4242, 'someone-else')).toBeUndefined();
    });
  });

  describe('github items', () => {
    const ITEM = { organization: 'immich-app', repository: 'immich', number: 4242 };
    const items = () =>
      db.selectFrom('github_item').selectAll().orderBy(['organization', 'repository', 'number']).execute();

    const event = (kind: GithubItemKind, updatedAt: string) => ({ ...ITEM, kind, updatedAt });
    const row = (kind: GithubItemKind, updatedAt: string, removed = false, bot = false) => ({
      ...ITEM,
      kind,
      updatedAt: new Date(updatedAt),
      bot,
      removed,
    });
    const record = (removed: boolean, kind: GithubItemKind, updatedAt: string) =>
      removed ? sut.removeGithubItem(event(kind, updatedAt)) : sut.upsertGithubItem(event(kind, updatedAt));

    it.each([
      { event: 'a newer', updatedAt: '2026-10-02T00:00:00Z' },
      { event: 'an equally recent', updatedAt: '2026-10-01T00:00:00Z' },
    ])('should keep one row per item, lowercased, and take the time of $event event', async ({ updatedAt }) => {
      await sut.upsertGithubItem({
        organization: 'Immich-App',
        repository: 'Immich',
        number: 4242,
        kind: GithubItemKind.Issue,
        updatedAt: new Date('2026-10-01T00:00:00Z'),
      });

      await sut.upsertGithubItem(event(GithubItemKind.Issue, updatedAt));

      expect(await items()).toEqual([row(GithubItemKind.Issue, updatedAt)]);
    });

    it("should record a bot's item, and set it from a later event of an item recorded before the column", async () => {
      await sut.upsertGithubItem({ ...event(GithubItemKind.PullRequest, '2026-10-01T00:00:00Z'), bot: true });
      expect(await items()).toEqual([row(GithubItemKind.PullRequest, '2026-10-01T00:00:00Z', false, true)]);

      await db.updateTable('github_item').set({ bot: false }).execute();
      await sut.upsertGithubItem({ ...event(GithubItemKind.PullRequest, '2026-10-02T00:00:00Z'), bot: true });

      expect(await items()).toEqual([row(GithubItemKind.PullRequest, '2026-10-02T00:00:00Z', false, true)]);
    });

    it('should leave an item as it is for an older event of its kind', async () => {
      await sut.upsertGithubItem(event(GithubItemKind.Issue, '2026-10-02T00:00:00Z'));

      await sut.upsertGithubItem(event(GithubItemKind.Issue, '2026-10-01T00:00:00Z'));

      expect(await items()).toEqual([row(GithubItemKind.Issue, '2026-10-02T00:00:00Z')]);
    });

    it.each([
      { issue: 'an', removed: false, event: 'an older', updatedAt: '2026-10-01T00:00:00Z' },
      { issue: 'an', removed: false, event: 'a newer', updatedAt: '2026-10-03T00:00:00Z' },
      { issue: 'a removed', removed: true, event: 'an older', updatedAt: '2026-10-01T00:00:00Z' },
      { issue: 'a removed', removed: true, event: 'an equally recent', updatedAt: '2026-10-02T00:00:00Z' },
    ])('should turn $issue issue into a discussion for $event discussion event', async ({ removed, updatedAt }) => {
      await record(removed, GithubItemKind.Issue, '2026-10-02T00:00:00Z');

      await sut.upsertGithubItem(event(GithubItemKind.Discussion, updatedAt));

      expect(await items()).toEqual([row(GithubItemKind.Discussion, updatedAt)]);
    });

    it.each([
      { discussion: 'a', removed: false, event: 'a newer', updatedAt: '2026-10-03T00:00:00Z' },
      { discussion: 'a', removed: false, event: 'an equally recent', updatedAt: '2026-10-02T00:00:00Z' },
      { discussion: 'a removed', removed: true, event: 'a newer', updatedAt: '2026-10-03T00:00:00Z' },
    ])('should leave $discussion discussion as it is for $event issue event', async ({ removed, updatedAt }) => {
      await record(removed, GithubItemKind.Discussion, '2026-10-02T00:00:00Z');

      await sut.upsertGithubItem(event(GithubItemKind.Issue, updatedAt));

      expect(await items()).toEqual([row(GithubItemKind.Discussion, '2026-10-02T00:00:00Z', removed)]);
    });

    it('should mark only that item removed, as of the removal, and leave a discussion as it is for an issue removal', async () => {
      const updatedAt = new Date('2026-10-01T00:00:00Z');
      await sut.upsertGithubItem({ ...ITEM, kind: GithubItemKind.Issue, updatedAt });
      await sut.upsertGithubItem({ ...ITEM, number: 4243, kind: GithubItemKind.Issue, updatedAt });
      await sut.upsertGithubItem({ ...ITEM, repository: 'static-pages', kind: GithubItemKind.Issue, updatedAt });
      await sut.upsertGithubItem({ ...ITEM, organization: 'futo-org', kind: GithubItemKind.Discussion, updatedAt });

      await sut.removeGithubItem({
        ...ITEM,
        organization: 'Immich-App',
        repository: 'Immich',
        kind: GithubItemKind.Issue,
        updatedAt: '2026-10-02T00:00:00Z',
      });
      await sut.removeGithubItem({
        ...ITEM,
        organization: 'futo-org',
        kind: GithubItemKind.Issue,
        updatedAt: '2026-10-02T00:00:00Z',
      });

      expect(
        (await items()).map(
          ({ organization, repository, number, updatedAt, removed }) =>
            `${organization}/${repository}#${number} ${updatedAt.toISOString()} ${removed}`,
        ),
      ).toEqual([
        'futo-org/immich#4242 2026-10-01T00:00:00.000Z false',
        'immich-app/immich#4242 2026-10-02T00:00:00.000Z true',
        'immich-app/immich#4243 2026-10-01T00:00:00.000Z false',
        'immich-app/static-pages#4242 2026-10-01T00:00:00.000Z false',
      ]);
    });

    it.each([
      { event: 'an older', updatedAt: '2026-10-01T00:00:00Z', removedAt: '2026-10-02T00:00:00Z' },
      { event: 'an equally recent', updatedAt: '2026-10-02T00:00:00Z', removedAt: '2026-10-02T00:00:00Z' },
      { event: 'a newer', updatedAt: '2026-10-03T00:00:00Z', removedAt: '2026-10-03T00:00:00Z' },
    ])(
      'should mark an item removed as of its newest event for $event removal of its kind',
      async ({ updatedAt, removedAt }) => {
        await sut.upsertGithubItem(event(GithubItemKind.Issue, '2026-10-02T00:00:00Z'));

        await sut.removeGithubItem(event(GithubItemKind.Issue, updatedAt));

        expect(await items()).toEqual([row(GithubItemKind.Issue, removedAt, true)]);
      },
    );

    it.each([
      { issue: 'an', removed: false },
      { issue: 'a removed', removed: true },
    ])(
      'should mark $issue issue removed as a discussion for a discussion removal, and keep it removed for an older event',
      async ({ removed }) => {
        await record(removed, GithubItemKind.Issue, '2026-10-01T00:00:00Z');
        await sut.removeGithubItem(event(GithubItemKind.Discussion, '2026-10-03T00:00:00Z'));

        await sut.upsertGithubItem(event(GithubItemKind.Discussion, '2026-10-02T00:00:00Z'));

        expect(await items()).toEqual([row(GithubItemKind.Discussion, '2026-10-03T00:00:00Z', true)]);
      },
    );

    it.each([
      { item: 'a seen', seen: true, event: 'an older', updatedAt: '2026-09-30T00:00:00Z' },
      { item: 'a seen', seen: true, event: 'an equally recent', updatedAt: '2026-10-01T00:00:00Z' },
      { item: 'an unseen', seen: false, event: 'an older', updatedAt: '2026-09-30T00:00:00Z' },
      { item: 'an unseen', seen: false, event: 'an equally recent', updatedAt: '2026-10-01T00:00:00Z' },
    ])(
      'should keep $item item removed for $event event of its kind delivered after the removal',
      async ({ seen, updatedAt }) => {
        if (seen) {
          await sut.upsertGithubItem(event(GithubItemKind.Issue, '2026-09-29T00:00:00Z'));
        }
        await sut.removeGithubItem(event(GithubItemKind.Issue, '2026-10-01T00:00:00Z'));

        await sut.upsertGithubItem(event(GithubItemKind.Issue, updatedAt));

        expect(await items()).toEqual([row(GithubItemKind.Issue, '2026-10-01T00:00:00Z', true)]);
      },
    );

    it('should bring a removed item back for a newer event of its kind', async () => {
      await sut.removeGithubItem(event(GithubItemKind.Issue, '2026-10-01T00:00:00Z'));

      await sut.upsertGithubItem(event(GithubItemKind.Issue, '2026-10-02T00:00:00Z'));

      expect(await items()).toEqual([row(GithubItemKind.Issue, '2026-10-02T00:00:00Z')]);
    });

    it('should get the items of a number in every repository, lowercased, and none of another number', async () => {
      const updatedAt = new Date('2026-10-01T00:00:00Z');
      await sut.upsertGithubItem({ ...ITEM, kind: GithubItemKind.Issue, updatedAt });
      await sut.upsertGithubItem({
        ...ITEM,
        organization: 'Futo-Org',
        repository: 'Grayjay',
        kind: GithubItemKind.PullRequest,
        updatedAt,
      });
      await sut.upsertGithubItem({ ...ITEM, number: 4243, kind: GithubItemKind.Discussion, updatedAt });

      const found = await sut.getGithubItemsByNumber(4242);

      expect(found.sort((a, b) => a.organization.localeCompare(b.organization))).toEqual([
        {
          organization: 'futo-org',
          repository: 'grayjay',
          number: 4242,
          kind: GithubItemKind.PullRequest,
          updatedAt,
          removed: false,
        },
        { ...ITEM, kind: GithubItemKind.Issue, updatedAt, removed: false },
      ]);
      expect(await sut.getGithubItemsByNumber(4244)).toEqual([]);
    });

    it('should leave a removed item out of the items of its number', async () => {
      await sut.upsertGithubItem({ ...ITEM, kind: GithubItemKind.Issue, updatedAt: '2026-10-01T00:00:00Z' });
      await sut.removeGithubItem({ ...ITEM, kind: GithubItemKind.Issue, updatedAt: '2026-10-02T00:00:00Z' });

      expect(await sut.getGithubItemsByNumber(4242)).toEqual([]);
    });

    it('should record every pull request as an item, lowercased and as of its latest update', async () => {
      const pullRequest = (
        nodeId: string,
        organization: string,
        repository: string,
        number: number,
        updatedAt: string,
      ) => sut.upsertPullRequest({ nodeId, organization, repository, number, updatedAt: new Date(updatedAt) });
      await pullRequest('PR_immich_older', 'Immich-App', 'Immich', 4242, '2026-10-01T00:00:00Z');
      await pullRequest('PR_immich_newer', 'immich-app', 'immich', 4242, '2026-10-03T00:00:00Z');
      await pullRequest('PR_futo', 'futo-org', 'grayjay', 7, '2026-09-01T00:00:00Z');
      const rolledBack = new Error('rolled back');

      await expect(
        db.transaction().execute(async (trx) => {
          await githubItems.down(trx);
          await githubItems.up(trx);
          expect(await trx.selectFrom('github_item').selectAll().orderBy('organization').execute()).toEqual([
            {
              organization: 'futo-org',
              repository: 'grayjay',
              number: 7,
              kind: GithubItemKind.PullRequest,
              updatedAt: new Date('2026-09-01T00:00:00Z'),
              removed: false,
            },
            { ...ITEM, kind: GithubItemKind.PullRequest, updatedAt: new Date('2026-10-03T00:00:00Z'), removed: false },
          ]);
          throw rolledBack;
        }),
      ).rejects.toBe(rolledBack);
    });
  });

  describe('pull request expansions', () => {
    const PULL_REQUEST = { organization: 'immich-app', repository: 'immich', number: 4242 };
    const expansion = (service: 'discord' | 'zulip', messageId: string, pullRequest = PULL_REQUEST) => ({
      service,
      messageId,
      channelId: service === 'discord' ? CHANNEL : null,
      ...pullRequest,
    });
    const setCreatedAt = (messageId: string, createdAt: string) =>
      db
        .updateTable('pull_request_expansion')
        .set({ createdAt: new Date(createdAt) })
        .where('messageId', '=', messageId)
        .execute();

    it('should list the expansions of the pull request created before the moment, oldest first, with how many pull requests each reply names', async () => {
      await sut.createPullRequestExpansions([
        expansion('zulip', '901'),
        expansion('zulip', '901', { ...PULL_REQUEST, number: 4243 }),
        expansion('zulip', '901', { ...PULL_REQUEST, repository: 'static-pages' }),
      ]);
      await sut.createPullRequestExpansions([expansion('discord', '300000000000000001')]);
      await sut.createPullRequestExpansions([expansion('zulip', '902', { ...PULL_REQUEST, organization: 'futo-org' })]);
      await sut.createPullRequestExpansions([expansion('zulip', '903')]);
      await setCreatedAt('901', '2026-10-02T00:00:00Z');
      await setCreatedAt('300000000000000001', '2026-10-01T00:00:00Z');
      await setCreatedAt('902', '2026-10-01T00:00:00Z');
      await setCreatedAt('903', '2026-10-04T00:00:00Z');

      expect(await sut.getPullRequestExpansions(PULL_REQUEST, new Date('2026-10-03T00:00:00Z'))).toEqual([
        {
          ...expansion('discord', '300000000000000001'),
          createdAt: new Date('2026-10-01T00:00:00Z'),
          pullRequestCount: 1,
        },
        { ...expansion('zulip', '901'), createdAt: new Date('2026-10-02T00:00:00Z'), pullRequestCount: 3 },
      ]);
    });

    it('should count the pull requests of a reply on its own service alone', async () => {
      await sut.createPullRequestExpansions([expansion('zulip', '901')]);
      await sut.createPullRequestExpansions([expansion('discord', '901', { ...PULL_REQUEST, number: 4243 })]);

      expect(await sut.getPullRequestExpansions(PULL_REQUEST, new Date(Date.now() + 60_000))).toEqual([
        expect.objectContaining({ service: 'zulip', messageId: '901', pullRequestCount: 1 }),
      ]);
    });

    it('should remove only the expansions created before the cutoff', async () => {
      await sut.createPullRequestExpansions([expansion('zulip', '901'), expansion('zulip', '902')]);
      await setCreatedAt('901', '2026-09-01T00:00:00Z');
      await setCreatedAt('902', '2026-10-01T00:00:00Z');

      await sut.removePullRequestExpansions(new Date('2026-09-15T00:00:00Z'));

      expect(await sut.getPullRequestExpansions(PULL_REQUEST, new Date('2026-10-02T00:00:00Z'))).toEqual([
        expect.objectContaining({ messageId: '902' }),
      ]);
    });
  });

  describe('zulip emotes', () => {
    it('should mark the emotes recorded before emotes were padded, so the next sync pads them', async () => {
      await sut.addZulipEmote('1', 'peepowidehappy');
      const rolledBack = new Error('rolled back');

      await expect(
        db.transaction().execute(async (trx) => {
          await emotePadded.down(trx);
          await emotePadded.up(trx);
          await trx.insertInto('zulip_emote').values({ discordEmoteId: '2', zulipName: 'catjam' }).execute();
          expect(
            await trx
              .selectFrom('zulip_emote')
              .select(['discordEmoteId', 'padded'])
              .orderBy('discordEmoteId')
              .execute(),
          ).toEqual([
            { discordEmoteId: '1', padded: false },
            { discordEmoteId: '2', padded: true },
          ]);
          throw rolledBack;
        }),
      ).rejects.toBe(rolledBack);
    });

    it('should mark every recorded emote unpadded, and keep it so on rollback, so the next sync looks at each again', async () => {
      await sut.addZulipEmote('1', 'widepeepohappy');
      await sut.addZulipEmote('2', 'catjam');
      const rolledBack = new Error('rolled back');

      await expect(
        db.transaction().execute(async (trx) => {
          await recheckEmotes.up(trx);
          expect(await trx.selectFrom('zulip_emote').select('padded').execute()).toEqual([
            { padded: false },
            { padded: false },
          ]);
          await recheckEmotes.down(trx);
          expect(await trx.selectFrom('zulip_emote').select('padded').execute()).toEqual([
            { padded: false },
            { padded: false },
          ]);
          throw rolledBack;
        }),
      ).rejects.toBe(rolledBack);
    });

    it('should record an emote once, under the name it was last recorded with, and list the records', async () => {
      await sut.addZulipEmote('1', 'peepowidehappy');
      await sut.addZulipEmote('1', 'renamed');
      await sut.addZulipEmote('2', 'catjam');

      const records = await sut.getZulipEmotes();
      expect(records.toSorted((a, b) => a.discordEmoteId.localeCompare(b.discordEmoteId))).toEqual([
        { discordEmoteId: '1', zulipName: 'renamed', padded: true, createdAt: expect.any(Date) },
        { discordEmoteId: '2', zulipName: 'catjam', padded: true, createdAt: expect.any(Date) },
      ]);
    });

    it('should mark an emote recorded before emotes were padded as padded when it is recorded again', async () => {
      await sut.addZulipEmote('1', 'peepowidehappy');
      await db.updateTable('zulip_emote').set({ padded: false }).execute();

      await sut.addZulipEmote('1', 'peepowidehappy');

      expect(await sut.getZulipEmotes()).toEqual([
        { discordEmoteId: '1', zulipName: 'peepowidehappy', padded: true, createdAt: expect.any(Date) },
      ]);
    });
  });

  describe('zulip command bots', () => {
    it('should add a bot once, and list the bots in the order they were added', async () => {
      const claude = await sut.addZulipCommandBot(30, 'Alice on Zulip (user 12)');
      const ci = await sut.addZulipCommandBot(29, 'Bob on Zulip (user 13)');

      expect(claude).toEqual({ userId: 30, createdBy: 'Alice on Zulip (user 12)', createdAt: expect.any(Date) });
      expect(await sut.addZulipCommandBot(30, 'Bob on Zulip (user 13)')).toBeUndefined();
      expect(await sut.getZulipCommandBots()).toEqual([claude, ci]);
    });

    it('should remove a listed bot, and say when there was none', async () => {
      await sut.addZulipCommandBot(30, 'Alice on Zulip (user 12)');

      expect(await sut.removeZulipCommandBot(30)).toBe(true);
      expect(await sut.removeZulipCommandBot(30)).toBe(false);
      expect(await sut.getZulipCommandBots()).toEqual([]);
    });
  });

  describe('zulip stickers', () => {
    it('should seed the stickers that were constants', async () => {
      const rolledBack = new Error('rolled back');
      await expect(
        db.transaction().execute(async (trx) => {
          await stickers.down(trx);
          await stickers.up(trx);
          const rows = await trx
            .selectFrom('zulip_sticker')
            .select(['name', 'image', 'createdBy'])
            .orderBy('name')
            .execute();
          expect(rows).toEqual(
            Object.entries({
              chugg: 'https://zuclaude.exe.xyz/stickers/chugg.gif',
              nice: 'https://media1.tenor.com/m/l3-VETEqSYkAAAAd/nice-noice.gif',
              'oh-god-the-emails': 'https://zuclaude.exe.xyz/stickers/oh-god-the-emails.png',
              stamppers: 'https://zuclaude.exe.xyz/stickers/stamppers.gif',
              'this-is-fine': 'https://media.giphy.com/media/QMHoU66sBXqqLqYvGO/giphy.gif',
              'unsee-juice': '![unsee-juice](/user_uploads/2/ed/ngCVicRM4MCEnzYdxl3knd6b/unsee-juice.png)',
              'we-are-checking': 'https://media1.tenor.com/m/wzhj-RbyNyIAAAAd/ferrari-f1.gif',
              'we-are-crying': 'https://media1.tenor.com/m/vjWI_-HHKdgAAAAd/ferrari-cry-ferrari.gif',
            }).map(([name, image]) => ({ name, image, createdBy: 'migration' })),
          );
          throw rolledBack;
        }),
      ).rejects.toBe(rolledBack);
    });

    it('should add a sticker, replace its image, list the stickers by name and remove one', async () => {
      await sut.setZulipSticker('party', 'https://example.com/party.gif', 'Alice on Zulip (user 12)');
      await sut.setZulipSticker('cake', 'https://example.com/cake.gif', 'Alice on Zulip (user 12)');
      const replaced = await sut.setZulipSticker(
        'party',
        '![party](/user_uploads/2/ab/cd/party.gif)',
        'Bob on Zulip (user 13)',
      );

      expect(replaced).toEqual({
        name: 'party',
        image: '![party](/user_uploads/2/ab/cd/party.gif)',
        createdBy: 'Bob on Zulip (user 13)',
        createdAt: expect.any(Date),
      });
      expect((await sut.getZulipStickers()).map(({ name, image }) => [name, image])).toEqual([
        ['cake', 'https://example.com/cake.gif'],
        ['party', '![party](/user_uploads/2/ab/cd/party.gif)'],
      ]);
      expect(await sut.removeZulipSticker('party')).toBe(true);
      expect(await sut.removeZulipSticker('party')).toBe(false);
      expect((await sut.getZulipStickers()).map(({ name }) => name)).toEqual(['cake']);
    });
  });

  describe('payments', () => {
    const payment = (id: string, overrides: Partial<NewPayment> = {}) =>
      sut.createPayment({
        event_id: id,
        id,
        amount: 9999,
        currency: 'usd',
        status: 'succeeded',
        description: 'immich-server',
        created: 1_700_000_000,
        livemode: true,
        data: '{}',
        quantity: 1,
        ...overrides,
      });

    it('should count every product key a live paid payment bought, not one per payment', async () => {
      await payment('pi_1', { quantity: 3 });
      await payment('order_1', { status: 'paid' });
      await payment('order_2', { status: 'paid', description: 'immich-client', quantity: 2 });
      await payment('pi_2', { livemode: false, quantity: 5 });
      await payment('pi_3', { status: 'requires_payment_method', quantity: 4 });

      expect(await sut.getTotalLicenseCount()).toEqual({ server: 4, client: 2 });
    });

    it('should record every payment made before quantities as one product key', async () => {
      await payment('pi_1', { quantity: 3 });
      const rolledBack = new Error('rolled back');

      await expect(
        db.transaction().execute(async (trx) => {
          await paymentQuantity.down(trx);
          await paymentQuantity.up(trx);
          expect(await trx.selectFrom('payment').select(['id', 'quantity']).execute()).toEqual([
            { id: 'pi_1', quantity: 1 },
          ]);
          throw rolledBack;
        }),
      ).rejects.toBe(rolledBack);
    });
  });
});
