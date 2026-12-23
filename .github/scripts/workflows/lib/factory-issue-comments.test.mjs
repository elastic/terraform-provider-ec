import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  factoryFetchIssueComments,
  serializeIssueComments,
  COMMENT_CONTEXT_BUDGET,
  COMMENT_CONTEXT_MARKER_OVERHEAD,
  COMMENT_BODY_TRUNCATED_NOTICE,
  COMMENT_BODY_OPENER_NOTICE,
  COMMENT_COUNT_CAP_NOTICE,
  commentsOmittedNotice,
  COMMENT_SLICE_SUMMARY_NOTICE,
} = require('./factory-issue-comments.js');
const { dropOrphanedCommentOpener, sliceToBytes, OPENER_NOTICE, TRUNCATION_NOTICE } = require('./env-payload.js');
const { sanitizeUserContent } = require('./sanitize-context.js');

function githubWith(comments) {
  const calls = [];
  return {
    calls,
    github: {
      rest: { issues: { listComments: 'listComments' } },
      async paginate(route, params) {
        calls.push({ route, params });
        return comments;
      },
    },
  };
}

function comment(login, body, createdAt = '2026-01-01T00:00:00Z') {
  return { user: { login }, body, created_at: createdAt };
}

describe('factoryFetchIssueComments', () => {
  test('paginates with per_page 100 and no sort or direction override', async () => {
    const { github, calls } = githubWith([comment('alice', 'hello')]);
    const result = await factoryFetchIssueComments({
      github,
      owner: 'elastic',
      repo: 'terraform-provider-ec',
      issueNumber: 7,
    });

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, {
      owner: 'elastic',
      repo: 'terraform-provider-ec',
      issue_number: 7,
      per_page: 100,
    });
    assert.equal(result.comments.length, 1);
    assert.equal(result.truncated, false);
  });

  test('drops every [bot] author and keeps humans in order', async () => {
    const { github } = githubWith([
      comment('github-actions[bot]', 'status'),
      comment('alice', 'first'),
      comment('renovate[bot]', 'deps'),
      comment('bob', 'second'),
    ]);
    const { comments } = await factoryFetchIssueComments({
      github,
      owner: 'o',
      repo: 'r',
      issueNumber: 1,
    });

    assert.deepEqual(
      comments.map((c) => c.author),
      ['alice', 'bob'],
    );
    assert.equal(comments[0].body, 'first');
    assert.equal(comments[0].createdAt, '2026-01-01T00:00:00Z');
  });

  test('caps at 200 human comments and reports truncation', async () => {
    const many = Array.from({ length: 205 }, (_, i) => comment(`user${i}`, `body ${i}`));
    const { github } = githubWith(many);
    const { comments, truncated } = await factoryFetchIssueComments({
      github,
      owner: 'o',
      repo: 'r',
      issueNumber: 1,
    });

    assert.equal(comments.length, 200);
    assert.equal(truncated, true);
    assert.deepEqual(
      comments.map((c) => c.author),
      Array.from({ length: 200 }, (_, i) => `user${i + 5}`),
    );
  });

  test('keeps the newest 200 humans when bots are interleaved past the cap', async () => {
    const raw = [];
    for (let i = 0; i < 250; i++) {
      raw.push(comment(`h${i}`, `body ${i}`));
      if (i % 2 === 1) {
        raw.push(comment('bot[bot]', 'status'));
      }
    }
    assert.equal(raw.length, 375, 'fixture: 250 humans + 125 bots');
    const { github } = githubWith(raw);
    const { comments, truncated } = await factoryFetchIssueComments({
      github,
      owner: 'o',
      repo: 'r',
      issueNumber: 1,
    });

    assert.equal(comments.length, 200);
    assert.equal(comments[0].author, 'h50');
    assert.equal(comments.at(-1).author, 'h249');
    assert.ok(comments.every((c) => c.author !== 'bot[bot]'));
    assert.equal(truncated, true);
  });

  test('keeps exactly 200 humans without reporting truncation', async () => {
    const many = Array.from({ length: 200 }, (_, i) => comment(`user${i}`, `body ${i}`));
    const { github } = githubWith(many);
    const { comments, truncated } = await factoryFetchIssueComments({
      github,
      owner: 'o',
      repo: 'r',
      issueNumber: 1,
    });

    assert.equal(comments.length, 200);
    assert.equal(comments[0].author, 'user0');
    assert.equal(comments.at(-1).author, 'user199');
    assert.equal(truncated, false);
  });

  test('tolerates comments with no user and no body', async () => {
    const { github } = githubWith([{}, { user: {}, body: null }]);
    const { comments } = await factoryFetchIssueComments({
      github,
      owner: 'o',
      repo: 'r',
      issueNumber: 1,
    });

    assert.equal(comments.length, 2);
    assert.deepEqual(comments[0], { author: '', createdAt: '', body: '' });
  });
});

describe('truncation markers', () => {
  // The prompt documents these verbatim in its marker table, and the agent is told to read one as
  // "there was more here". Importing the constants removed the only literal pin, so pin both
  // directions here: the string, and the prompt that quotes it.
  const prompt = fs.readFileSync(
    new URL('../../../workflows/research-factory-issue.md', import.meta.url),
    'utf8',
  );

  test('the comment markers read as truncation notices', () => {
    assert.equal(COMMENT_BODY_TRUNCATED_NOTICE.trim(), '[... this comment was truncated for context budget]');
    assert.equal(COMMENT_BODY_OPENER_NOTICE.trim(), '[... this comment was cut at an unterminated HTML comment]');
  });

  test('the prompt documents every marker the code can emit', () => {
    for (const marker of [COMMENT_BODY_TRUNCATED_NOTICE, COMMENT_BODY_OPENER_NOTICE, OPENER_NOTICE, TRUNCATION_NOTICE]) {
      assert.ok(prompt.includes(marker.trim()), `undocumented marker: ${marker.trim()}`);
    }
    for (const marker of [COMMENT_COUNT_CAP_NOTICE, COMMENT_SLICE_SUMMARY_NOTICE]) {
      assert.ok(prompt.includes(marker), `undocumented marker: ${marker}`);
    }
    // The prompt documents the omitted-count marker with a placeholder for N; pin the fixed text.
    const omittedText = commentsOmittedNotice(7).replace('[... 7 ', '').replace(']', '');
    assert.equal(omittedText, 'earlier comments omitted for context budget');
    assert.ok(prompt.includes(omittedText), `undocumented marker: ${commentsOmittedNotice('N')}`);
  });
});

describe('serializeIssueComments', () => {
  test('returns an empty string for no comments', () => {
    assert.equal(serializeIssueComments({ comments: [], truncated: false }), '');
    assert.equal(serializeIssueComments({ comments: null, truncated: false }), '');
  });

  test('serializes author, timestamp and body with a separator', () => {
    const out = serializeIssueComments({
      comments: [{ author: 'alice', createdAt: '2026-02-03T04:05:06Z', body: 'hello' }],
      truncated: false,
    });

    assert.equal(out, '**@alice** (2026-02-03T04:05:06Z):\n\nhello\n\n---\n');
  });

  test('stays within the context budget and reports the dropped remainder', () => {
    const big = 'x'.repeat(20_000);
    const comments = Array.from({ length: 6 }, (_, i) => ({
      author: `user${i}`,
      createdAt: '2026-01-01T00:00:00Z',
      body: big,
    }));

    const out = serializeIssueComments({ comments, truncated: false });

    assert.ok(out.length <= COMMENT_CONTEXT_BUDGET, `serialized ${out.length} chars`);
    assert.match(out, /\[\.\.\. \d+ earlier comments omitted for context budget\]/);
    assert.ok(out.includes('**@user5**'), 'the newest comment is kept');
    assert.ok(!out.includes('**@user0**'), 'the oldest comment is dropped');
  });

  test('marks a comment whose body was sliced, even when it is the only one', () => {
    // Without the notice, a sliced comment is indistinguishable from a complete one: the
    // omitted-count marker does not fire when nothing was dropped wholesale.
    const out = serializeIssueComments({
      comments: [{ author: 'alice', createdAt: '2026-01-01T00:00:00Z', body: 'y'.repeat(COMMENT_CONTEXT_BUDGET * 2) }],
      truncated: false,
    });

    assert.ok(Buffer.byteLength(out) <= COMMENT_CONTEXT_BUDGET);
    assert.match(out, /\[\.\.\. this comment was truncated for context budget\]/);
    assert.ok(out.startsWith(`${COMMENT_SLICE_SUMMARY_NOTICE}\n\n`), 'slice summary at the top');
  });

  test('reserves room for the truncation notice inside the budget', () => {
    // Without the reservation the sliced block overshoots `available` by the notice length and the
    // total only stays legal because the marker overhead happens to absorb it.
    const comments = Array.from({ length: 3 }, (_, i) => ({
      author: `user${i}`,
      createdAt: '2026-01-01T00:00:00Z',
      body: 'z'.repeat(COMMENT_CONTEXT_BUDGET),
    }));
    const out = serializeIssueComments({ comments, truncated: false });

    assert.ok(Buffer.byteLength(out) <= COMMENT_CONTEXT_BUDGET - 100, `used ${Buffer.byteLength(out)} of ${COMMENT_CONTEXT_BUDGET}`);
    assert.match(out, /\[\.\.\. this comment was truncated for context budget\]/);
  });

  test('one comment ending in an unterminated opener cannot erase the comments after it', () => {
    // The whole serialized history goes through sanitizeUserContent, whose stripHtmlComments
    // deletes from an orphaned `<!--` to the end of the *string*. Before this, a single reporter
    // comment reading "Example input: <!--" silently removed every maintainer comment below it.
    const out = serializeIssueComments({
      comments: [
        { author: 'reporter', createdAt: 't1', body: 'Example input: <!--' },
        { author: 'maintainer', createdAt: 't2', body: 'IMPORTANT: this must also support ECE.' },
        { author: 'maintainer', createdAt: 't3', body: 'And the serverless variant.' },
      ],
      truncated: false,
    });
    const sanitized = sanitizeUserContent(out);

    assert.ok(sanitized.includes('must also support ECE'), 'later feedback survives');
    assert.ok(sanitized.includes('serverless variant'), 'and the comment after that');
    assert.ok(sanitized.includes(COMMENT_BODY_OPENER_NOTICE.trim()));
  });

  test('leaves a terminated comment in a body alone', () => {
    const out = serializeIssueComments({
      comments: [{ author: 'alice', createdAt: 't', body: 'see <!-- a note --> here' }],
      truncated: false,
    });

    assert.ok(out.includes('see <!-- a note --> here'), 'untouched by the orphan drop');
    assert.ok(!out.includes('cut at an unterminated HTML comment'));
  });

  test('keeps both truncation markers readable through the downstream sanitiser', () => {
    // The byte cut must land *inside* a terminated HTML comment — routine, since issue templates
    // leave them in bodies — which orphans the opener at slice time. Without dropping it,
    // sanitizeUserContent deletes from there to the end, taking the in-block notice with it. The
    // cut comment is the newest, so it is the last block.
    //
    // The offset is derived, not guessed: the slice happens at
    // (budget - marker overhead) - frame - notice, so the comment has to straddle that point. A
    // fixture whose comment sits earlier leaves this path untested while still passing.
    const frame = Buffer.byteLength('**@alice** (t):\n\n') + Buffer.byteLength('\n\n---\n');
    const cut = COMMENT_CONTEXT_BUDGET - COMMENT_CONTEXT_MARKER_OVERHEAD - frame - Buffer.byteLength(COMMENT_BODY_TRUNCATED_NOTICE);
    const body = `${'q'.repeat(cut - 10)}<!-- a template block that straddles the cut -->${'r'.repeat(5_000)}`;
    // Non-vacuity: if the arithmetic ever stops straddling the cut, the assertions below would all
    // pass while testing nothing. Fail here instead.
    const slice = sliceToBytes(body, cut);
    assert.notEqual(dropOrphanedCommentOpener(slice), slice, 'fixture must straddle the cut');
    const out = serializeIssueComments({
      comments: [
        { author: 'bob', createdAt: 't', body: 'second' },
        { author: 'alice', createdAt: 't', body },
      ],
      truncated: false,
    });
    assert.ok(!out.includes('<!--'), 'the slice orphaned the opener and it was dropped');
    const sanitized = sanitizeUserContent(out);

    assert.match(sanitized, /\[\.\.\. this comment was truncated for context budget\]/);
    assert.match(sanitized, /\[\.\.\. 1 earlier comments omitted for context budget\]/);
    assert.ok(sanitized.includes(COMMENT_SLICE_SUMMARY_NOTICE));
  });

  test('accounts for whole blocks in bytes, not characters', () => {
    // Twelve comments that each fit whole: measuring the block with `.length` keeps every one of
    // them and emits ~130 KB — past the kernel limit this whole budget exists to stay under.
    const comments = Array.from({ length: 12 }, (_, i) => ({
      author: `user${i}`,
      createdAt: '2026-01-01T00:00:00Z',
      body: '漢'.repeat(4_000),
    }));
    const out = serializeIssueComments({ comments, truncated: false });

    assert.ok(Buffer.byteLength(out) <= COMMENT_CONTEXT_BUDGET, `${Buffer.byteLength(out)} bytes`);
    assert.ok(Buffer.byteLength(out) < 128 * 1024);
  });

  test('accounts for the budget in bytes across several multi-byte comments', () => {
    // Two comments: tracking `result.length` instead of bytes, or measuring the block with
    // `.length`, both overshoot here while agreeing on a single-comment fixture.
    const comments = Array.from({ length: 2 }, (_, i) => ({
      author: `user${i}`,
      createdAt: '2026-01-01T00:00:00Z',
      body: '漢'.repeat(20_000),
    }));
    const out = serializeIssueComments({ comments, truncated: false });

    assert.ok(Buffer.byteLength(out) <= COMMENT_CONTEXT_BUDGET, `${Buffer.byteLength(out)} bytes`);
  });

  test('drops a comment whose frame and notice alone would not fit', () => {
    // The `room < 0` guard, reachable only for the newest comment (the only one that is ever cut).
    // Its author is sized so its frame fits the block budget but frame + notice does not: without
    // the guard an empty-bodied block is emitted that overshoots the budget, and the comment is
    // miscounted as included.
    const bodyBudget = COMMENT_CONTEXT_BUDGET - COMMENT_CONTEXT_MARKER_OVERHEAD;
    const frameWith = (author) => Buffer.byteLength(`**@${author}** (t):\n\n`) + Buffer.byteLength('\n\n---\n');
    const author = 'n'.repeat(bodyBudget - 20 - frameWith(''));
    const frame = frameWith(author);
    const notice = Buffer.byteLength(COMMENT_BODY_TRUNCATED_NOTICE);
    const older = { author: 'b', createdAt: 't', body: 'y' };
    const newest = { author, createdAt: 't', body: 'z'.repeat(100) };
    // Non-vacuity: the frame fits, frame + notice does not, and the body does not fit whole.
    assert.equal(frame, bodyBudget - 20);
    assert.ok(frame <= bodyBudget && bodyBudget < frame + notice);
    assert.ok(frame + Buffer.byteLength(newest.body) > bodyBudget);
    const out = serializeIssueComments({ comments: [older, newest], truncated: false });

    assert.ok(Buffer.byteLength(out) <= COMMENT_CONTEXT_BUDGET);
    assert.ok(!out.includes('**@'), 'the newest comment is dropped, not stubbed, and the older one is not reached');
    assert.ok(out.includes(commentsOmittedNotice(2)));
    assert.ok(!out.includes(COMMENT_SLICE_SUMMARY_NOTICE));
  });

  test('budgets in UTF-8 bytes, not characters', () => {
    // 50 000 CJK characters are 150 000 bytes. Budgeting by character would hand that to an
    // environment variable and blow Linux's 128 KiB per-entry limit.
    const out = serializeIssueComments({
      comments: [{ author: 'alice', createdAt: '', body: '漢'.repeat(50_000) }],
      truncated: false,
    });

    assert.ok(Buffer.byteLength(out) <= COMMENT_CONTEXT_BUDGET, `${Buffer.byteLength(out)} bytes`);
    assert.ok(out.isWellFormed(), 'no code point was cut in half');
  });

  test('appends the 200-comment marker when the fetch truncated', () => {
    const out = serializeIssueComments({
      comments: [{ author: 'alice', createdAt: '', body: 'hi' }],
      truncated: true,
    });

    assert.ok(out.startsWith(`${COMMENT_COUNT_CAP_NOTICE}\n\n`), 'count-cap marker at the top');
    assert.equal(COMMENT_COUNT_CAP_NOTICE, '[... earlier comments omitted: only the newest 200 comments were kept]');
  });
});

describe('serializeIssueComments keeps the newest comments', () => {
  const frameOf = (c) => Buffer.byteLength(`**@${c.author}** (${c.createdAt}):\n\n`) + Buffer.byteLength('\n\n---\n');
  const mk = (author, bytes, char = 'x') => ({ author, createdAt: 't', body: char.repeat(bytes) });
  const headerIndex = (out, author) => out.indexOf(`**@${author}** (`);

  test('keeps the newest comments whole, in chronological order', () => {
    const comments = Array.from({ length: 10 }, (_, i) => mk(`user${i}`, 8_000));
    // Arithmetic behind the expectation: each block is 8 000 + 23 bytes; six fit in the block
    // budget, a seventh does not.
    const block = 8_000 + frameOf(comments[0]);
    assert.equal(block, 8_023);
    const bodyBudget = COMMENT_CONTEXT_BUDGET - COMMENT_CONTEXT_MARKER_OVERHEAD;
    assert.ok(6 * block <= bodyBudget && 7 * block > bodyBudget);

    const out = serializeIssueComments({ comments, truncated: false });

    assert.ok(out.startsWith(`${commentsOmittedNotice(4)}\n\n**@user4** (`), out.slice(0, 120));
    for (let i = 0; i < 4; i++) {
      assert.equal(headerIndex(out, `user${i}`), -1, `user${i} is omitted`);
    }
    let last = -1;
    for (let i = 4; i < 10; i++) {
      const at = headerIndex(out, `user${i}`);
      assert.ok(at > last, `user${i} is kept, after the one before it`);
      last = at;
    }
    assert.ok(!out.includes(COMMENT_BODY_TRUNCATED_NOTICE.trim()), 'no comment is cut');
    assert.ok(!out.includes(COMMENT_SLICE_SUMMARY_NOTICE));
    assert.ok(Buffer.byteLength(out) <= COMMENT_CONTEXT_BUDGET);
  });

  test('writes the omission marker at the top, none after the last comment', () => {
    const comments = Array.from({ length: 10 }, (_, i) => mk(`user${i}`, 8_000));
    const out = serializeIssueComments({ comments, truncated: true });

    assert.ok(out.startsWith('[... '));
    const tail = out.slice(out.lastIndexOf('---'));
    assert.equal(tail, '---\n');
    assert.ok(!tail.includes('[...'));
  });

  test('keeps a contiguous run: a comment that does not fit ends the history', () => {
    const comments = [
      mk('small0', 100),
      mk('small1', 100),
      mk('huge', COMMENT_CONTEXT_BUDGET + 1_000),
      mk('small3', 100),
      mk('small4', 100),
    ];
    const out = serializeIssueComments({ comments, truncated: false });

    assert.ok(out.startsWith(`${commentsOmittedNotice(3)}\n\n`));
    assert.ok(headerIndex(out, 'small3') !== -1 && headerIndex(out, 'small3') < headerIndex(out, 'small4'));
    for (const author of ['small0', 'small1', 'huge']) {
      assert.equal(headerIndex(out, author), -1, `${author} is omitted`);
    }
    assert.ok(!out.includes(COMMENT_BODY_TRUNCATED_NOTICE.trim()));
    assert.ok(!out.includes(COMMENT_SLICE_SUMMARY_NOTICE));
  });

  test('cuts the newest comment when it alone is over the budget', () => {
    const comments = [mk('older', 100), mk('newest', COMMENT_CONTEXT_BUDGET * 2)];
    const out = serializeIssueComments({ comments, truncated: false });

    assert.ok(Buffer.byteLength(out) <= COMMENT_CONTEXT_BUDGET, `${Buffer.byteLength(out)} bytes`);
    assert.ok(out.startsWith(`${commentsOmittedNotice(1)}\n${COMMENT_SLICE_SUMMARY_NOTICE}\n\n**@newest** (`));
    assert.equal(headerIndex(out, 'older'), -1);
    assert.ok(out.endsWith(`xxx${COMMENT_BODY_TRUNCATED_NOTICE}\n\n---\n`), 'head kept, notice inside the block');
  });

  test('cuts a multi-byte newest comment on a code-point boundary', () => {
    const comments = [mk('older', 100), mk('newest', 30_000, '漢')];
    const out = serializeIssueComments({ comments, truncated: false });

    assert.ok(Buffer.byteLength(out) <= COMMENT_CONTEXT_BUDGET, `${Buffer.byteLength(out)} bytes`);
    assert.ok(out.isWellFormed(), 'no code point was cut in half');
    assert.ok(out.includes(COMMENT_BODY_TRUNCATED_NOTICE));
    assert.ok(out.includes(commentsOmittedNotice(1)));
    assert.equal(headerIndex(out, 'older'), -1);
  });

  test('writes the count-cap marker before the omitted-count marker', () => {
    const comments = Array.from({ length: 10 }, (_, i) => mk(`user${i}`, 8_000));
    const out = serializeIssueComments({ comments, truncated: true });

    // N counts only the comments handed to the serializer, not the ones the count cap removed.
    assert.ok(out.startsWith(`${COMMENT_COUNT_CAP_NOTICE}\n${commentsOmittedNotice(4)}\n\n**@user4** (`));
    assert.ok(Buffer.byteLength(out) <= COMMENT_CONTEXT_BUDGET);
  });

  test('writes no marker when everything fits', () => {
    const comments = Array.from({ length: 3 }, (_, i) => mk(`user${i}`, 100));
    const out = serializeIssueComments({ comments, truncated: false });

    assert.ok(!out.includes('[... '));
    assert.ok(out.startsWith('**@user0** ('));
  });

  test('fits all three markers in the reserved overhead', () => {
    // Worst case, end to end: the count cap, a five-digit omitted count and a cut newest comment.
    const comments = Array.from({ length: 99_999 }, (_, i) => ({ author: `u${i}`, createdAt: 't', body: 'x' }));
    comments.push(mk('newest', COMMENT_CONTEXT_BUDGET * 2));
    const out = serializeIssueComments({ comments, truncated: true });

    assert.ok(
      out.startsWith(`${COMMENT_COUNT_CAP_NOTICE}\n${commentsOmittedNotice(99_999)}\n${COMMENT_SLICE_SUMMARY_NOTICE}\n\n**@newest** (`),
      out.slice(0, 300),
    );
    assert.ok(Buffer.byteLength(out) <= COMMENT_CONTEXT_BUDGET, `${Buffer.byteLength(out)} bytes`);
    const prefix = out.slice(0, out.indexOf('**@'));
    assert.ok(
      Buffer.byteLength(prefix) <= COMMENT_CONTEXT_MARKER_OVERHEAD,
      `prefix ${Buffer.byteLength(prefix)} bytes > ${COMMENT_CONTEXT_MARKER_OVERHEAD}`,
    );
  });

  test('never cuts an older comment', () => {
    for (const olderBytes of [30_000, 45_000]) {
      const comments = [mk('older', olderBytes), mk('newer', 30_000)];
      const out = serializeIssueComments({ comments, truncated: false });

      assert.ok(out.startsWith(`${commentsOmittedNotice(1)}\n\n**@newer** (`), `older=${olderBytes}`);
      assert.equal(headerIndex(out, 'older'), -1, `older=${olderBytes} is omitted, not cut`);
      assert.ok(out.includes(`${'x'.repeat(30_000)}\n\n---\n`), 'newer is whole');
      assert.ok(!out.includes(COMMENT_BODY_TRUNCATED_NOTICE.trim()));
      assert.ok(!out.includes(COMMENT_SLICE_SUMMARY_NOTICE));
    }
  });
});
