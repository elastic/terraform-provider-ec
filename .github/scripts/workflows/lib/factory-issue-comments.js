/**
 * Shared comment helpers for the factory issue intake workflows.
 */

const { byteLength, sliceToBytes, dropOrphanedCommentOpener } = require('./env-payload.js');

/** Count cap on the comment history: the newest this many comments are kept. */
const MAX_FACTORY_COMMENTS = 200;

/**
 * Fetches human-authored comments for an issue, paginated, with bot filtering and a hard cap that
 * keeps the newest `MAX_FACTORY_COMMENTS` human comments.
 *
 * @param {{ github: object, owner: string, repo: string, issueNumber: number }} params
 * @returns {Promise<{ comments: Array<{author: string, createdAt: string, body: string}>, truncated: boolean }>}
 */
async function factoryFetchIssueComments({ github, owner, repo, issueNumber }) {
  const allComments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: issueNumber,
    per_page: 100,
  });

  const humanComments = allComments
    .filter((comment) => !comment.user?.login?.endsWith('[bot]'))
    .map((comment) => ({
      author: comment.user?.login ?? '',
      createdAt: comment.created_at ?? '',
      body: comment.body ?? '',
    }));

  return {
    comments: humanComments.slice(-MAX_FACTORY_COMMENTS),
    truncated: humanComments.length > MAX_FACTORY_COMMENTS,
  };
}

/**
 * Budget in **UTF-8 bytes**, not characters. The serialized history is handed between
 * pre-activation steps as an environment variable, and Linux caps a single entry at 128 KiB — a
 * 50 000-character budget is 150 000 bytes of CJK, which kills the exporting step with `E2BIG`
 * after the trigger label has already been consumed. See `lib/env-payload.js`.
 */
const COMMENT_CONTEXT_BUDGET = 50_000;
/**
 * Bytes reserved for the omission markers written at the top of the history. Sized for all three
 * markers at once (with a five-digit omitted count) plus the blank separator line, with headroom.
 */
const COMMENT_CONTEXT_MARKER_OVERHEAD = 256;
/**
 * Appended inside the newest comment when it alone did not fit the budget. Without it a sliced
 * comment is indistinguishable from a complete one — the agent and the critic would read a
 * half-stated requirement as the whole requirement.
 */
const COMMENT_BODY_TRUNCATED_NOTICE = '\n\n[... this comment was truncated for context budget]';
/**
 * Appended when a comment body is cut at an unterminated `<!--`. The whole serialized history is
 * passed through `sanitizeUserContent` downstream, whose `stripHtmlComments` deletes from an
 * orphaned opener to the end of the *string* — so one comment ending mid-comment silently erases
 * every comment after it, maintainer feedback included. Trimming the one body that carries the
 * opener costs that comment's tail; not trimming costs the rest of the history.
 */
const COMMENT_BODY_OPENER_NOTICE = '\n\n[... this comment was cut at an unterminated HTML comment]';
/** First line of the history when the fetch hit the count cap. */
const COMMENT_COUNT_CAP_NOTICE = `[... earlier comments omitted: only the newest ${MAX_FACTORY_COMMENTS} comments were kept]`;
/**
 * Line at the top of the history when earlier comments were left out to stay within the budget.
 *
 * @param {number} n number of comments left out
 * @returns {string}
 */
function commentsOmittedNotice(n) {
  return `[... ${n} earlier comments omitted for context budget]`;
}
/** Line at the top of the history when the comment below it (the newest) was cut. */
const COMMENT_SLICE_SUMMARY_NOTICE = '[... the comment below was truncated for context budget]';

/**
 * Serializes captured issue comments into a deterministic markdown string for agent prompts.
 *
 * Keeps a contiguous run of the newest comments that fit the budget whole, emitted oldest first.
 * The first comment (walking back from the newest) that does not fit whole is left out together
 * with every older one. Only the newest comment is ever cut: when it alone is over the budget its
 * beginning is kept and marked. Omission markers are written at the top, before the first comment.
 *
 * @param {{ comments: Array<{author: string, createdAt: string, body: string}>, truncated: boolean }} params
 * @returns {string}
 */
function serializeIssueComments({ comments, truncated }) {
  if (!Array.isArray(comments) || comments.length === 0) {
    return '';
  }

  const bodyBudget = COMMENT_CONTEXT_BUDGET - COMMENT_CONTEXT_MARKER_OVERHEAD;
  const blocks = [];
  let usedBytes = 0;
  let bodySliced = false;

  for (let i = comments.length - 1; i >= 0; i--) {
    const comment = comments[i];
    const header = `**@${comment.author || ''}** (${comment.createdAt || ''}):\n\n`;
    const raw = comment.body || '';
    // Applied to every body, not only to the one the budget slices: an orphaned opener erases the
    // rest of the history whether or not this comment was truncated.
    const trimmed = dropOrphanedCommentOpener(raw);
    const body = trimmed === raw ? raw : `${trimmed}${COMMENT_BODY_OPENER_NOTICE}`;
    const footer = '\n\n---\n';
    const available = bodyBudget - usedBytes;

    const fullBlock = header + body + footer;
    if (byteLength(fullBlock) <= available) {
      blocks.push(fullBlock);
      usedBytes += byteLength(fullBlock);
      continue;
    }

    // Does not fit whole. An older comment is left out, with everything before it, so the kept
    // comments stay contiguous.
    if (blocks.length > 0) {
      break;
    }

    // The newest comment alone is over the budget: keep its beginning and say so inside the block.
    // If the frame, or the frame plus the notice, would not fit, it is left out instead.
    const frameBytes = byteLength(header) + byteLength(footer);
    if (frameBytes > available) {
      break;
    }
    const room = available - frameBytes - byteLength(COMMENT_BODY_TRUNCATED_NOTICE);
    if (room < 0) {
      break;
    }
    // Same hazard as the env payloads: a cut landing inside an HTML comment orphans the opener,
    // and `sanitizeUserContent` downstream then deletes from there to the end of the string —
    // taking this notice with it. Issue templates leave such comments in bodies routinely.
    const truncatedBody = dropOrphanedCommentOpener(sliceToBytes(body, room));
    const block = header + truncatedBody + COMMENT_BODY_TRUNCATED_NOTICE + footer;
    blocks.push(block);
    usedBytes += byteLength(block);
    bodySliced = true;
    break;
  }

  const markers = [];
  if (truncated) {
    markers.push(COMMENT_COUNT_CAP_NOTICE);
  }
  const omitted = comments.length - blocks.length;
  if (omitted > 0) {
    markers.push(commentsOmittedNotice(omitted));
  }
  if (bodySliced) {
    markers.push(COMMENT_SLICE_SUMMARY_NOTICE);
  }
  const prefix = markers.length > 0 ? `${markers.join('\n')}\n\n` : '';

  return prefix + blocks.reverse().join('');
}

if (typeof module !== 'undefined') {
  module.exports = {
    factoryFetchIssueComments,
    serializeIssueComments,
    MAX_FACTORY_COMMENTS,
    COMMENT_CONTEXT_BUDGET,
    COMMENT_CONTEXT_MARKER_OVERHEAD,
    COMMENT_BODY_TRUNCATED_NOTICE,
    COMMENT_BODY_OPENER_NOTICE,
    COMMENT_COUNT_CAP_NOTICE,
    commentsOmittedNotice,
    COMMENT_SLICE_SUMMARY_NOTICE,
  };
}
