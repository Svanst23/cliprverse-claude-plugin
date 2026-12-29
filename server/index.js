#!/usr/bin/env node
/*
 * Cliprverse for Claude: a small local MCP server (stdio).
 *
 * It passes a fixed set of video-editing requests to the Cliprverse app on this Mac, at 127.0.0.1, and hands back
 * the parts of each answer that the person asked for. It has no dependencies, opens no other connection, reads no
 * files, writes no files and stores nothing. Every tool Claude can see is written out below.
 */
'use strict';

const http = require('node:http');
const readline = require('node:readline');

const VERSION = '1.0.0';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const APP = new URL(process.env.CLIPRVERSE_ADDRESS || 'http://127.0.0.1:48137/mcp/local');
const ANSWER_MS = 90_000;          // an image of a clip can take a while to draw on a busy Mac
const HEARTBEAT_MS = 30_000;       // the app's Settings page shows "connected" while these arrive
const MOST_BYTES = 12_000_000;

if (APP.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(APP.hostname)) {
  process.stderr.write('Cliprverse: the address must be this computer.\n');
  process.exit(1);
}

const CLOSED = 'Cliprverse is not open on this Mac, so nothing was changed. Open the Cliprverse app (version 1.0.22 or later), then try again. ' +
  'The app is a separate download from https://cliprverse.com. Help: https://cliprverse.com/support.html';

// ---------------------------------------------------------------------------------------------------------------- input

const VIDEO = { type: 'string', minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$', description: 'The video_id from list_videos or import_video.' };
const CLIP = { type: 'integer', minimum: 1, description: 'The clip_number from get_clips.' };
const TIME = { type: 'string', pattern: '^(\\d{1,2}:)?\\d{1,2}:\\d{2}(\\.\\d{1,3})?$' };
const SHAPE = { type: 'string', enum: ['tall', 'square', 'wide'], description: 'Picture shape: tall (9:16), square (1:1) or wide (16:9).' };
const VIDEO_FILE = /\.(mp4|mov|m4v|mkv|webm|avi)$/i;
const FRAMING = ['auto', 'follow', 'stack', 'speaker', 'split', 'splitfit', 'blur', 'crop'];
const CAPTIONS = ['pop', 'sun', 'clean', 'spotlight', 'punch', 'build', 'typewriter', 'two', 'subtitle', 'impact', 'comic', 'marker',
  'classy', 'glow', 'ghost', 'invert', 'glass', 'footsteps', 'story', 'off'];

const input = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const reads = (title) => ({ title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
const adds = (title) => ({ title, readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
const changes = (title, idempotentHint = true) => ({ title, readOnlyHint: false, destructiveHint: true, idempotentHint, openWorldHint: false });

// --------------------------------------------------------------------------------------------------------------- answers

const pick = (from, ...names) => Object.fromEntries(names.filter((n) => from?.[n] !== undefined && from[n] !== null && from[n] !== '').map((n) => [n, from[n]]));

function clipRow(c, full) {
  return {
    ...pick(c, 'clip_number', 'title', 'starts_at', 'ends_at', 'seconds', 'shape', 'framing'),
    ...(full ? pick(c, 'what_is_said', 'filler_words', 'slow_parts') : {}),
    exported: Boolean(c.saved ?? c.exported),
    ...(c.saved_at ? { file: c.saved_at } : {}),
    ...(c.editor ? { editor: c.editor } : {}),
  };
}

const progress = (r) => ({
  ...pick(r, 'video_id', 'status', 'step', 'percent_done'),
  ...(r.error ? { error: plain(r.error) } : {}),
});

// --------------------------------------------------------------------------------------------------------------- the tools
// app: the request made to Cliprverse. send: its arguments. show: what is handed back of the answer.

const TOOLS = [
  {
    name: 'list_videos', annotations: reads('List videos'),
    description: 'Lists the videos in the Cliprverse library on this Mac, newest first, with each video_id, file name, status and number of clips.',
    inputSchema: input({ limit: { type: 'integer', minimum: 1, maximum: 200, default: 30, description: 'Most videos to return.' } }),
    app: 'list_videos', send: () => ({}),
    show: (r, a) => {
      const all = r.videos || [];
      return { videos: all.slice(0, a.limit ?? 30).map((v) => pick(v, 'video_id', 'video', 'status', 'clips')), total: all.length };
    },
  },
  {
    name: 'import_video', annotations: adds('Import a video'),
    description: 'Adds one video file on this Mac to the Cliprverse library and starts transcribing it on the Mac. The original file is not changed. ' +
      'Returns a video_id; transcription continues in the background. Web links are not supported.',
    inputSchema: input({
      file_path: { type: 'string', minLength: 2, maxLength: 1024, pattern: '^/', description: 'Full path of the video file, for example /Users/me/Movies/talk.mp4.' },
      language: { type: 'string', pattern: '^(auto|[a-z]{2,3})$', default: 'auto', description: 'Spoken language as a code such as en or es, or auto to detect it.' },
    }, ['file_path']),
    check: (a) => {
      if (!VIDEO_FILE.test(a.file_path)) throw new Told('That is not a video file Cliprverse can import. Nothing was added. Use a file such as .mp4, .mov, .m4v, .mkv or .webm.');
    },
    app: 'add_video', send: (a) => ({ video_file: a.file_path, language: a.language ?? 'auto' }),
    show: (r) => {
      if (r.status === 'needs_consent') {
        throw new Told(`This video is on another disk, so Cliprverse has to make a full copy of it (${r.copy_size || 'its full size'}). ` +
          'Nothing was added. To allow the copy, add the video in the Cliprverse app itself.');
      }
      if (!r.video_id) throw new Told('Cliprverse did not find one video at that path. Nothing was added. Check the full path of the file.');
      return { ...progress(r), ...pick(r, 'video') };
    },
  },
  {
    name: 'wait_for_video', annotations: reads('Wait for a video'),
    description: 'Waits up to 25 seconds for the current work on one video (transcribing, making, changing or exporting clips) and returns its status. ' +
      'done is false when the work is still running.',
    inputSchema: input({ video_id: VIDEO, seconds: { type: 'integer', minimum: 5, maximum: 25, default: 20, description: 'Longest time to wait.' } }, ['video_id']),
    app: 'wait_for_video', send: (a) => ({ video_id: a.video_id, seconds: a.seconds ?? 20 }),
    show: (r) => ({ ...progress(r), done: Boolean(r.done), ...(r.clips ? { clips: r.clips.map((c) => pick(c, 'clip_number', 'title', 'seconds', 'exported')) } : {}) }),
  },
  {
    name: 'read_transcript', annotations: reads('Read a transcript'),
    description: 'Returns what is said in one video, sentence by sentence with start and end times. A long transcript comes in parts: ' +
      'continues_at, when present, is the from_time of the next part.',
    inputSchema: input({
      video_id: VIDEO,
      from_time: { ...TIME, description: 'Start of the stretch, as h:mm:ss. Default: the beginning.' },
      to_time: { ...TIME, description: 'End of the stretch, as h:mm:ss. Default: the end.' },
    }, ['video_id']),
    app: 'read_transcript', send: (a) => ({ ...a }),
    show: (r) => pick(r, 'video_length', 'lines', 'continues_at'),
  },
  {
    name: 'search_transcript', annotations: reads('Search a transcript'),
    description: 'Finds the transcript lines of one video that contain the given words, with their times.',
    inputSchema: input({
      video_id: VIDEO,
      words: { type: 'string', minLength: 1, maxLength: 200, description: 'Words to look for.' },
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Most lines to return.' },
    }, ['video_id', 'words']),
    app: 'search_transcript', send: (a) => ({ video_id: a.video_id, words: a.words, limit: a.limit ?? 20 }),
    show: (r) => pick(r, 'matches', 'lines'),
  },
  {
    name: 'get_clips', annotations: reads('Get clips'),
    description: 'Returns the clips made from one video: number, title, times, shape, framing, whether it is exported, the exported file path and a link to it in the ' +
      'Cliprverse editor. With clip_number, returns only that clip with its spoken words and counts of filler words and pauses.',
    inputSchema: input({ video_id: VIDEO, clip_number: CLIP }, ['video_id']),
    app: 'get_clips', send: (a) => ({ ...a }),
    show: (r, a) => ({ ...progress(r), ...pick(r, 'video', 'video_length'), clips: (r.clips || []).map((c) => clipRow(c, a.clip_number)) }),
  },
  {
    name: 'create_clips', annotations: adds('Create clips'),
    description: 'Makes new editable draft clips from chosen times in one video. The original video and existing clips are not changed, and no video file is exported. ' +
      'The drafts are made in the background.',
    inputSchema: input({
      video_id: VIDEO,
      clips: {
        type: 'array', minItems: 1, maxItems: 20, description: 'The clips to make, each 2 seconds to 15 minutes long.',
        items: input({
          starts_at: { ...TIME, description: 'Start time in the video, as h:mm:ss or h:mm:ss.cc.' },
          ends_at: { ...TIME, description: 'End time in the video, as h:mm:ss or h:mm:ss.cc.' },
          title: { type: 'string', minLength: 1, maxLength: 120, description: 'Short title for the clip.' },
        }, ['starts_at', 'ends_at', 'title']),
      },
      shape: SHAPE,
      snap_to_speech: { type: 'boolean', default: false, description: 'true moves each start and end to the nearest sentence or word. false keeps the exact times.' },
    }, ['video_id', 'clips']),
    check: (a) => {
      a.clips.forEach((c, i) => {
        const long = seconds(c.ends_at) - seconds(c.starts_at);
        if (long < 2) throw new Told(`clips[${i}]: ends_at must be at least 2 seconds after starts_at. Nothing was made.`);
        if (long > 900) throw new Told(`clips[${i}]: a clip can be at most 15 minutes long. Nothing was made.`);
      });
    },
    app: 'cut_clips', send: (a) => ({ video_id: a.video_id, clips: a.clips, exact_times: !a.snap_to_speech, ...(a.shape ? { shape: a.shape } : {}) }),
    show: (r) => ({ ...progress(r), ...pick(r, 'clips_being_cut') }),
  },
  {
    name: 'update_clip', annotations: changes('Change a clip'),
    description: 'Changes one draft clip: its start and end, framing, caption style or shape, and removes or restores filler words and pauses. Only the given fields change. A clip lasts 2 seconds to 15 minutes. ' +
      'The original video is not changed. If the clip was already exported, Cliprverse 1.0.22 removes its exported MP4 file until it is exported again.',
    inputSchema: input({
      video_id: VIDEO, clip_number: CLIP,
      starts_at: { ...TIME, description: 'New start, as a time in the original video.' },
      ends_at: { ...TIME, description: 'New end, as a time in the original video.' },
      framing: { type: 'string', enum: FRAMING, description: 'auto chooses for each shot, follow keeps one face in view, stack tiles two or three people, speaker shows whoever talks, ' +
        'split and splitfit put a face camera above the screen, blur shows the whole picture on a blurred background, crop zooms in.' },
      captions: { type: 'string', enum: CAPTIONS, description: 'Caption style, or off.' },
      shape: SHAPE,
      remove_filler_words: { type: 'boolean', description: 'true cuts out ums, uhs and words repeated by mistake.' },
      remove_pauses: { type: 'boolean', description: 'true cuts out silent gaps.' },
      restore_removed_parts: { type: 'boolean', description: 'true puts back everything that was cut out inside the clip.' },
    }, ['video_id', 'clip_number']),
    check: (a) => {
      if (!Object.entries(a).some(([k, v]) => !['video_id', 'clip_number'].includes(k) && v !== false)) {
        throw new Told('Give at least one change, such as captions, framing or ends_at. Nothing was changed.');
      }
      if (a.starts_at && a.ends_at && seconds(a.ends_at) <= seconds(a.starts_at)) throw new Told('ends_at must be after starts_at. Nothing was changed.');
    },
    app: 'change_clip',
    send: (a) => ({
      ...pick(a, 'video_id', 'clip_number', 'starts_at', 'ends_at', 'framing', 'captions', 'shape'),
      ...(a.starts_at || a.ends_at ? { times_in: 'video' } : {}),
      ...(a.remove_filler_words ? { remove_filler_words: true } : {}),
      ...(a.remove_pauses ? { remove_slow_parts: true } : {}),
      ...(a.restore_removed_parts ? { put_all_parts_back: true } : {}),
    }),
    show: progress,
  },
  {
    name: 'rename_clip', annotations: changes('Rename a clip'),
    description: 'Replaces the title of one clip.',
    inputSchema: input({ video_id: VIDEO, clip_number: CLIP, title: { type: 'string', minLength: 1, maxLength: 120, description: 'The new title.' } }, ['video_id', 'clip_number', 'title']),
    app: 'set_clip_details', send: (a) => ({ ...a }),
    show: (r) => pick(r, 'clip_number', 'title'),
  },
  {
    name: 'view_clip', annotations: reads('View a clip'),
    description: 'Returns one image with still frames from a clip, in order, each marked with its time in the clip. It has no sound or movement.',
    inputSchema: input({
      video_id: VIDEO, clip_number: CLIP,
      frames: { type: 'integer', minimum: 2, maximum: 12, default: 6, description: 'Number of frames.' },
      from_second: { type: 'number', minimum: 0, description: 'Start of the part to show, in seconds of the clip.' },
      to_second: { type: 'number', minimum: 0, description: 'End of the part to show, in seconds of the clip.' },
    }, ['video_id', 'clip_number']),
    app: 'see_clip', send: (a) => ({ video_id: a.video_id, clip_number: a.clip_number, pictures: a.frames ?? 6, ...pick(a, 'from_second', 'to_second') }),
    show: (r) => (r.remaining !== undefined ? { ready: false, note: 'The preview is still being drawn. The same request works again in a few seconds.' } : pick(r, 'status', 'seconds')),
  },
  {
    name: 'check_clip', annotations: reads('Check a clip'),
    description: 'Measures one clip for technical problems: words cut in half, silence, black frames, uneven sound levels, and captions or titles that are cut off or cover a face. ' +
      'It does not judge the content.',
    inputSchema: input({ video_id: VIDEO, clip_number: CLIP }, ['video_id', 'clip_number']),
    app: 'check_clip', send: (a) => ({ ...a }),
    show: (r) => ({
      ...pick(r, 'clip_number', 'seconds', 'measured'),
      ...(r.remaining !== undefined ? { ready: false } : {}),
      found: (r.found || []).map((f) => ({ at: f.at, problem: plain(f.what), ...(plain(f.do) ? { suggestion: plain(f.do) } : {}) })),
    }),
  },
  {
    name: 'export_clip', annotations: changes('Export a clip'),
    description: 'Makes an MP4 file of one clip on this Mac. It runs in the background; get_clips shows the file path when it is finished. ' +
      'Cliprverse 1.0.22 replaces the clip\'s earlier exported file. Nothing is uploaded or posted.',
    inputSchema: input({ video_id: VIDEO, clip_number: CLIP }, ['video_id', 'clip_number']),
    app: 'save_clip', send: (a) => ({ ...a }),
    show: (r) => ({ ...progress(r), ...pick(r, 'clip_number', 'version') }),
  },
  {
    name: 'stop_work', annotations: changes('Stop current work'),
    description: 'Cancels the work now running or waiting for one video: transcribing, making or changing clips, or exporting. Finished clips and files stay.',
    inputSchema: input({ video_id: VIDEO }, ['video_id']),
    app: 'stop_work', send: (a) => ({ ...a }),
    show: (r) => ({ ...pick(r, 'video_id', 'stopped'), message: (r.stopped || []).length ? 'The work was stopped.' : 'Nothing was running.' }),
  },
];

// ------------------------------------------------------------------------------------------------------------ small helpers

class Told extends Error {}        // a message that is safe and useful to show as it is

function seconds(time) {
  return time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
}

// Some messages from the app name tools that are not offered here. Those sentences
// are left out, so Claude is never pointed at something it cannot use. Only the app's messages pass through this, never a
// title, a transcript or a file name.
const APP_NAMES = new Map(TOOLS.filter((t) => t.app !== t.name).map((t) => [t.app, t.name]));
const OFFERED = new Set(TOOLS.map((t) => t.name));
const FIELDS = new Set(['video_id', 'clip_number', 'starts_at', 'ends_at', 'from_time', 'to_time', 'remove_filler_words']);

function plain(text) {
  const clean = String(text ?? '').replace(/^Error executing tool \w+: /, '').replace(/\s*\([^()]*\b[a-z]+_[a-z_]+\b[^()]*\)/g, '');
  return clean.split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/\b[a-z]+(?:_[a-z0-9]+)+\b/g, (w) => APP_NAMES.get(w) || w))
    .filter((s) => (s.match(/\b[a-z]+(?:_[a-z0-9]+)+\b/g) || []).every((w) => OFFERED.has(w) || FIELDS.has(w)))
    .join(' ').trim().slice(0, 600);
}

/** Checks the arguments against the tool's own schema. Returns the first problem, in words, or ''. */
function wrong(value, schema, at) {
  const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  const fits = schema.type === 'integer' ? Number.isInteger(value) : schema.type === 'number' ? Number.isFinite(value) : kind === schema.type;
  if (!fits) return `${at} must be ${/^[aeiou]/.test(schema.type) ? 'an' : 'a'} ${schema.type}.`;
  if (schema.enum && !schema.enum.includes(value)) return `${at} must be one of: ${schema.enum.join(', ')}.`;
  if (schema.minimum !== undefined && value < schema.minimum) return `${at} must be ${schema.minimum} or more.`;
  if (schema.maximum !== undefined && value > schema.maximum) return `${at} must be ${schema.maximum} or less.`;
  if (schema.minLength && value.trim().length < schema.minLength) return `${at} cannot be empty.`;
  if (schema.maxLength && value.length > schema.maxLength) return `${at} is too long (most: ${schema.maxLength} characters).`;
  if (schema.pattern && !new RegExp(schema.pattern).test(value)) return `${at} is not in the expected form. ${schema.description || ''}`.trim();
  if (schema.type === 'array') {
    if (value.length < (schema.minItems ?? 0)) return `${at} needs at least ${schema.minItems} item.`;
    if (value.length > (schema.maxItems ?? Infinity)) return `${at} takes at most ${schema.maxItems} items.`;
    for (const [i, item] of value.entries()) { const no = wrong(item, schema.items, `${at}[${i}]`); if (no) return no; }
  }
  if (schema.type === 'object') {
    const inside = (key) => (at === 'arguments' ? key : `${at}.${key}`);
    for (const key of schema.required) if (value[key] === undefined) return `${inside(key)} is required.`;
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema.properties, key)) return `${inside(key)} is not a field of this tool.`;
      const no = wrong(value[key], schema.properties[key], inside(key)); if (no) return no;
    }
  }
  return '';
}

// -------------------------------------------------------------------------------------------------- talking to the Cliprverse app

let client = 'Claude';             // the name the Claude app gives itself, shown in Cliprverse's Settings
let checked = false;               // Cliprverse, and not another program, answers at the address

function ask(method, params, { wait = ANSWER_MS, signal } = {}) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }));
  return new Promise((resolve, reject) => {
    const request = http.request(APP, {
      method: 'POST', signal, agent: false,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'content-length': body.length, 'x-cliprverse-app': client },
    }, (reply) => {
      const parts = []; let size = 0;
      reply.on('data', (part) => { size += part.length; if (size > MOST_BYTES) request.destroy(new Told('The answer from Cliprverse was too large.')); else parts.push(part); });
      reply.on('error', reject);
      reply.on('end', () => {
        let text = Buffer.concat(parts).toString('utf8').trim();
        if (/^(event|data):/.test(text)) text = text.split('\n').filter((l) => l.startsWith('data:')).pop().slice(5);
        try {
          const answer = JSON.parse(text);
          if (answer?.jsonrpc !== '2.0') throw new Error('not an MCP answer');
          resolve(answer);
        } catch { reject(new Told(STRANGER)); }
      });
    });
    const timer = setTimeout(() => request.destroy(Object.assign(new Error('slow'), { code: 'SLOW' })), wait);
    request.on('close', () => clearTimeout(timer));
    request.on('error', reject);
    request.end(body);
  });
}

const STRANGER = 'Another program is answering at the address Cliprverse uses on this Mac. Your request was not passed on. Quit that program, open Cliprverse again, then try again.';

async function connect(signal) {
  if (checked) return;
  const hello = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: client, version: VERSION } }, { wait: 10_000, signal });
  if (hello.result?.serverInfo?.name !== 'Cliprverse') throw new Told(STRANGER);
  checked = true;
}

async function run(tool, args, signal) {
  const problem = wrong(args, tool.inputSchema, 'arguments');
  if (problem) throw new Told(problem);
  tool.check?.(args);
  await connect(signal);
  const answer = await ask('tools/call', { name: tool.app, arguments: tool.send(args) }, { signal });
  if (answer.error) throw new Told(plain(answer.error.message) || 'Cliprverse could not do this. Nothing was changed.');
  const content = answer.result?.content || [];
  const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  if (answer.result?.isError) {
    if (/unknown tool/i.test(text)) throw new Told('This version of Cliprverse does not support that. Update Cliprverse to 1.0.22 or later.');
    if (/no such job/i.test(text)) throw new Told('There is no video with that video_id. list_videos returns the valid ones.');
    throw new Told(plain(text) || 'Cliprverse could not do this with these values. Nothing was changed.');
  }
  const pictures = content.filter((c) => c.type === 'image').map(({ data, mimeType }) => ({ type: 'image', data, mimeType }));
  if (!text) return pictures;
  let found;
  try { found = JSON.parse(text); } catch { throw new Told('Cliprverse gave an answer this extension could not read. Check that Cliprverse is up to date.'); }
  return [...pictures, { type: 'text', text: JSON.stringify(tool.show(found, args)) }];
}

function explain(problem) {
  if (problem instanceof Told) return problem.message;
  if (['ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(problem.code)) { checked = false; return CLOSED; }
  if (problem.code === 'SLOW') return 'Cliprverse did not answer in time. It may be busy with a long step, and the request may still finish. get_clips shows the current state.';
  process.stderr.write(`Cliprverse: ${problem.stack || problem}\n`);
  return 'This extension had a problem and could not finish the request. Quit and reopen Cliprverse, then try again. Help: https://cliprverse.com/support.html';
}

// ------------------------------------------------------------------------------------------------------------ talking to Claude

const say = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const running = new Map();
let heartbeat;

async function hear(message) {
  const { id, method, params = {} } = message;
  if (method === 'notifications/cancelled') return running.get(params?.requestId)?.abort();
  if (id === undefined || id === null || !method) return undefined;      // other notifications, and answers to nothing we asked
  if (method === 'initialize') {
    client = String(params?.clientInfo?.name || 'Claude').replace(/[^\x20-\x7e]/g, '').slice(0, 60) || 'Claude';
    heartbeat ??= setInterval(() => { ask('ping', {}, { wait: 5000 }).catch(() => { checked = false; }); }, HEARTBEAT_MS).unref();
    return say({ id, result: {
      protocolVersion: PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[1],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'cliprverse', title: 'Cliprverse', version: VERSION, websiteUrl: 'https://cliprverse.com' },
    } });
  }
  if (method === 'ping') return say({ id, result: {} });
  if (method === 'tools/list') {
    return say({ id, result: { tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, title: annotations.title, description, inputSchema, annotations })) } });
  }
  if (method !== 'tools/call') return say({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  const tool = TOOLS.find((t) => t.name === params?.name);
  if (!tool) return say({ id, error: { code: -32602, message: `Unknown tool: ${params?.name}` } });
  const stop = new AbortController();
  running.set(id, stop);
  try {
    const content = await run(tool, params.arguments ?? {}, stop.signal);
    if (!stop.signal.aborted) say({ id, result: { content } });
  } catch (problem) {
    if (!stop.signal.aborted) say({ id, result: { content: [{ type: 'text', text: explain(problem) }], isError: true } });
  } finally { running.delete(id); }
  return undefined;
}

process.stdout.on('error', () => process.exit(0));      // the Claude app closed
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { say({ id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  if (message === null || typeof message !== 'object' || Array.isArray(message)) { say({ id: null, error: { code: -32600, message: 'Invalid Request' } }); return; }
  hear(message).catch((problem) => process.stderr.write(`Cliprverse: ${problem.stack || problem}\n`));
});
