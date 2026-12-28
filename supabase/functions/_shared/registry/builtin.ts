// Built-in registry entries: every tool ARO Code and Workspace can call today, the background job engines, and the
// method skills (SKILL.md). Names and behaviour are the existing ones; this only describes them in one place.
// tests/registry_test.ts checks that every tool the agents define has an entry here, so nothing runs undescribed.

import type { OpClass } from '../connect/classes.ts';
import { SKILLS } from '../skills/index.ts';
import { APPLICATION_SKILLS } from '../profile/skills.ts';
import { VISUAL_SKILLS } from '../visual/skills.ts';
import type { SkillCategory, SkillEnvironment, SkillManifest, SkillStatus, SkillSurface } from './manifest.ts';

const VERSION = '1.0.0';

type ToolRow = [title: string, description: string, category: SkillCategory, permission: OpClass, environment: SkillEnvironment, surfaces: SkillSurface[]];

const CODE: SkillSurface[] = ['code'];
const STUDIO: SkillSurface[] = ['studio'];
const BOTH: SkillSurface[] = ['code', 'studio'];

/** Tools of aro-agent (ARO Code) and aro-studio (Workspace). */
const TOOLS: Record<string, ToolRow> = {
  // Repository: read.
  list_files: ['List files', 'List the files of a folder in the repository.', 'code', 'read', 'service', CODE],
  read_file: ['Read a file', 'Read a file from the repository.', 'code', 'read', 'service', CODE],
  search_code: ['Search code', 'Search the repository for text.', 'code', 'read', 'service', CODE],
  grep: ['Grep', 'Search file contents with a pattern.', 'code', 'read', 'service', CODE],
  find_files: ['Find files', 'Find files by name.', 'code', 'read', 'service', CODE],
  git_history: ['Git history', 'Read recent commits for files.', 'code', 'read', 'service', CODE],
  other_repo: ['Read another repository', 'Read another repository the user named (read-only).', 'code', 'read', 'service', CODE],
  show_changes: ['Show changes', 'Show the changes made so far.', 'code', 'read', 'none', CODE],
  get_ci_status: ['CI status', 'Read the checks of the pull request.', 'code', 'read', 'service', CODE],
  // Repository: change.
  write_file: ['Write a file', 'Create or replace a file (kept until commit).', 'code', 'write', 'none', CODE],
  edit_file: ['Edit a file', 'Replace exact text in a file.', 'code', 'write', 'none', CODE],
  work_in_parallel: ['Several tasks at once', 'Helpers do separate parts of the work at the same time.', 'code', 'write', 'none', CODE],
  apply_patch: ['Apply a patch', 'Apply a unified diff.', 'code', 'write', 'none', CODE],
  delete_file: ['Delete a file', 'Delete a file (kept until commit).', 'code', 'write', 'none', CODE],
  discard_changes: ['Discard changes', 'Drop changes not yet committed.', 'code', 'write', 'none', CODE],
  revert_commit: ['Revert a commit', 'Undo a commit ARO made, with a new commit.', 'code', 'write', 'service', CODE],
  commit_and_push: ['Commit and push', 'Commit the changes and push them (with approval).', 'code', 'write', 'service', CODE],
  create_pull_request: ['Open a pull request', 'Open a pull request (with approval).', 'code', 'write', 'service', CODE],
  merge_pull_request: ['Merge a pull request', 'Merge the pull request (with approval).', 'code', 'destructive', 'service', CODE],
  // Running code.
  run_in_sandbox: ['Run in the sandbox', 'Run commands in an isolated sandbox with the repository.', 'code', 'destructive', 'sandbox', CODE],
  run_python: ['Run Python', 'Run a Python script in the sandbox.', 'data', 'destructive', 'sandbox', CODE],
  check_in_browser: ['Check in a browser', 'Serve the app in the sandbox and look at it in a browser.', 'code', 'destructive', 'browser', CODE],
  sandbox_result: ['Sandbox result', 'Collect the result of a sandbox run.', 'code', 'read', 'sandbox', CODE],
  inspect_environment: ['Inspect the environment', 'See which tools and versions the sandbox has.', 'code', 'read', 'sandbox', CODE],
  provision_tool: ['Install a tool', 'Install a checked tool from the catalogue into the sandbox.', 'code', 'write', 'sandbox', CODE],
  // Knowledge.
  web_search: ['Web search', 'Search the web.', 'research', 'read', 'none', BOTH],
  read_webpage: ['Read a web page', 'Read the text of a web page.', 'research', 'read', 'none', BOTH],
  lookup_docs: ['Look up docs', "Read a library's official documentation.", 'research', 'read', 'none', CODE],
  look_up_part: ['Look up a part', "Pins, package and the maker's data sheet of a real electronic part.", 'science', 'read', 'none', BOTH],
  read_skill: ['Read a skill', 'Open the instructions of a method skill.', 'planning', 'read', 'none', CODE],
  calculate: ['Calculate', 'Exact arithmetic.', 'science', 'read', 'none', BOTH],
  date_math: ['Date maths', 'Exact date and time arithmetic.', 'science', 'read', 'none', BOTH],
  // Talking to the user.
  set_plan: ['Set the plan', 'Write or update the plan (big plans wait for approval).', 'planning', 'read', 'none', CODE],
  ask_user: ['Ask the user', 'Ask the user a question and wait for the answer.', 'planning', 'read', 'none', CODE],
  // Connections (both agents).
  find_tools: ['Find tools', 'Search the connected tools for the right one.', 'connections', 'read', 'none', BOTH],
  check_connection: ['Check a connection', 'See whether a service is connected, and offer to connect it.', 'connections', 'read', 'none', BOTH],
  hand_over: ['Hand over to another Studio', 'Offer a button that takes the work, with a complete request, to the Studio that does it.', 'planning', 'read', 'none', BOTH],
  // Service connections (ARO Code, with approval for changes).
  supabase_projects: ['Supabase projects', 'List the Supabase projects the user connected.', 'connections', 'read', 'service', CODE],
  supabase_query: ['Supabase query', 'Run a read-only SQL query on a connected Supabase project.', 'data', 'read', 'service', CODE],
  supabase_apply_sql: ['Supabase SQL change', 'Apply a SQL change to a connected Supabase project (with approval).', 'data', 'destructive', 'service', CODE],
  supabase_auth_settings: ['Supabase auth settings', 'Read the auth settings of a connected Supabase project.', 'connections', 'read', 'service', CODE],
  supabase_update_auth_settings: ['Change Supabase auth', 'Change auth settings of a connected Supabase project (with approval).', 'connections', 'admin', 'service', CODE],
  firebase_rules: ['Firebase rules', 'Read the security rules of a connected Firebase project.', 'connections', 'read', 'service', CODE],
  firebase_deploy_rules: ['Deploy Firebase rules', 'Deploy security rules to a connected Firebase project (with approval).', 'connections', 'admin', 'service', CODE],
  // Workspace.
  check_tool_call: ['Check a tool call', "Get the result of a tool still running on the user's computer.", 'computer', 'read', 'bridge', STUDIO],
  cloud_blender: ['Cloud Blender', 'Build a 3D scene with Blender in the cloud.', '3d', 'financial', 'gpu', STUDIO],
  cloud_blender_animation: ['Cloud animation', 'Render a Blender animation in the cloud.', 'video', 'financial', 'gpu', STUDIO],
  cloud_blender_result: ['Cloud Blender result', 'Collect a cloud Blender build.', '3d', 'read', 'gpu', STUDIO],
};

/** Background job engines (aro-jobs). Preview: built, but its live run is still waiting (see docs/ARO_CAPABILITY_ROADMAP.md). */
const ENGINES: Record<string, [title: string, description: string, category: SkillCategory, environment: SkillEnvironment, status: SkillStatus]> = {
  'research.report': ['Research report', 'A cited research report from the web.', 'research', 'none', 'live'],
  'text.document': ['Document', 'A long document written in sections.', 'documents', 'none', 'live'],
  'video.motion': ['ARO Video', 'A motion-design video from a prompt.', 'video', 'sandbox', 'live'],
  'video.showcase': ['Showcase film', 'A 3D product or vehicle showcase film.', 'video', 'gpu', 'live'],
  'video.blender': ['Animation', 'A Blender animation in chunks.', 'video', 'gpu', 'preview'],
  '3d.from_image': ['3D from a photo', 'A 3D model of an object from a photo.', '3d', 'gpu', 'preview'],
  'image.generate': ['Image', 'A picture from a prompt.', 'image', 'gpu', 'preview'],
  'image.best': ['Image, best quality', 'A large, very detailed picture from a prompt (ARO Image 2.0). Slower and dearer than Image; does not edit photos.', 'image', 'gpu', 'preview'],
  'poster.make': ['Poster', 'A poster, flyer, invitation or cover with the right words, drawn by code as a print picture and a PDF, and changed in plain words.', 'image', 'sandbox', 'preview'],
  'video.clips': ['Find clips', 'Find the best moments of a video for shorts.', 'video', 'sandbox', 'preview'],
  'video.clip': ['Cut a clip', 'Cut a vertical short with captions.', 'video', 'sandbox', 'preview'],
  'sheet.xlsx': ['Excel workbook', 'An Excel workbook with working formulas and charts, checked before it is saved.', 'data', 'none', 'preview'],
  'slides.pptx': ['Slide deck', 'A PowerPoint deck, with charts where the numbers call for one, whose text is measured to fit every slide.', 'presentation', 'none', 'preview'],
  'electronics.design': ['Electronics design', 'A circuit simulated in ngspice, or a digital design in SystemVerilog that is simulated, turned into gates, proven and placed on an FPGA type. Needs the tools of the sandbox image.', 'science', 'sandbox', 'preview'],
  'electronics.board': ['Circuit board', 'A two-layer circuit board from real parts to a KiCad project and factory files, checked with KiCad, for the current in its copper and for its heat. Needs the board machine.', 'science', 'sandbox', 'preview'],
  'electronics.chip': ['Chip layout', 'Draws a finished digital design as silicon in the open SKY130 process (GDSII), checks it with the open chip tools and runs its own tests on the finished gates. Needs the board machine.', 'science', 'sandbox', 'preview'],
  'explain.film': ['Step-by-step explanation', 'Shows how something technical works as a short moving drawing: parts, connections and what happens in each step. Says on every step whether it is a concept drawing or comes from a tested design.', 'science', 'none', 'preview'],
  'explain.video': ['Explanation as a video', 'Turns a step-by-step explanation into an MP4, rendering only the steps that changed.', 'video', 'sandbox', 'preview'],
  'browser.task': ['Browser task', "Works a website in the browser on the user's computer, step by step, asking before it sends anything.", 'computer', 'bridge', 'preview'],
  'code.project': ['Background build', 'ARO Code working on a repository in the background.', 'code', 'sandbox', 'live'],
  'bench.models': ['Model test bench', 'Admin: compare models on coding tasks.', 'code', 'sandbox', 'live'],
};

function toolEntry(name: string, row: ToolRow): SkillManifest {
  const [title, description, category, permission, environment, surfaces] = row;
  return { name, title, description, kind: 'capability', category, permission, environment, surfaces, status: 'live', source: 'builtin', version: VERSION };
}

export function builtinEntries(): SkillManifest[] {
  return [
    ...Object.entries(TOOLS).map(([name, row]) => toolEntry(name, row)),
    ...Object.entries(ENGINES).map(([name, [title, description, category, environment, status]]): SkillManifest => ({
      name, title, description, kind: 'capability', category, permission: 'write', environment, surfaces: ['jobs'], status, source: 'builtin', version: VERSION,
    })),
    ...SKILLS.map((s): SkillManifest => ({
      name: s.name, title: s.title, description: s.description, kind: 'method', category: 'code', permission: 'read', environment: 'none',
      surfaces: CODE, status: 'live', source: 'builtin', version: VERSION, tools: ['read_skill'], license: s.license,
    })),
    // Stage 9: ways of working through an application in a browser task (instructions for the model; ARO's code
    // keeps the safety rules). Preview until a live run on a real site.
    ...APPLICATION_SKILLS.map((s): SkillManifest => ({
      name: s.id, title: s.title, description: s.description, kind: 'method', category: 'business', permission: 'write', environment: 'browser',
      surfaces: ['jobs'], status: 'preview', source: 'builtin', version: VERSION, tools: ['browser.task'],
    })),
    // ARO Vision: working with photos of real things (docs/VISUAL_INTELLIGENCE.md). Preview until a live run.
    ...VISUAL_SKILLS.map((s): SkillManifest => ({
      name: s.id, title: s.title, description: s.description, kind: s.steps ? 'method' : 'capability', category: s.id === 'technical-report-generation' ? 'documents' : 'science',
      permission: s.permissions.includes('project memory') ? 'write' : 'read', environment: 'none', surfaces: ['visual'], status: 'preview', source: 'builtin', version: VERSION,
      tools: s.tools, inputs: s.inputs, needs: s.needs, dependsOn: s.dependsOn, access: s.permissions, safety: s.safety, verify: s.verify,
    })),
  ];
}
