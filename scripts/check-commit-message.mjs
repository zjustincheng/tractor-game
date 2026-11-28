import { readFileSync } from 'node:fs';
import process from 'node:process';
import console from 'node:console';

// Keep the repository's imperative subjects instead of requiring a new prefix style.
const verbs = new Set(
  'Add Adjust Align Allow Apply Avoid Bring Build Bump Cache Check Clarify Clean Close Compare Configure Connect Consolidate Copy Correct Cover Create Cut Declare Default Defer Delete Deploy Detect Disable Document Drop Enable Enforce Ensure Expand Expose Extend Extract Fail Filter Fix Follow Format Generate Group Guard Handle Hide Honor Ignore Implement Improve Include Initialize Install Keep Limit Link List Load Log Make Match Merge Migrate Move Normalize Open Optimize Parse Pass Pin Play Port Preserve Prevent Print Protect Publish Read Rebuild Record Reduce Refresh Refactor Reject Release Remove Rename Render Repair Replace Report Require Reset Resolve Respect Restore Restrict Retry Return Reuse Revert Review Rotate Run Save Scan Schedule Secure Select Separate Serialize Serve Set Share Show Sign Simplify Skip Sort Split Start Stop Store Stream Strengthen Support Swap Sync Teach Test Track Train Treat Trim Unify Unlock Update Upgrade Use Validate Verify Wait Wrap'.split(
    ' ',
  ),
);
const message = readFileSync(process.argv[2], 'utf8');
const subject = message.split(/\r?\n/)[0];
const errors = [];
if (!subject || subject.length > 72 || subject !== subject.trim())
  errors.push(
    'Use a nonempty subject of at most 72 characters without surrounding whitespace.',
  );
const summary = subject?.replace(/^(?:fixup!|squash!) /, '') ?? '';
const [verb, ...rest] = summary.split(' ');
if (!verbs.has(verb) || !rest.join(' ').trim())
  errors.push(
    'Start with a capitalized imperative verb and describe the change, e.g. "Add room validation".',
  );
if (summary.endsWith('.'))
  errors.push('Omit the final period from the subject.');
if (errors.length) {
  console.error('Invalid commit message:\n' + errors.join('\n'));
  process.exitCode = 1;
}
