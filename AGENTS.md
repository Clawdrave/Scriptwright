# Scriptwright: instructions for AI agents

Scriptwright is a screenwriting app. You help a writer with their screenplay through Scriptwright's
MCP tools: reading it, writing new material, revising lines, and checking format and length.
The writer is in charge: they review each of your edits as a suggestion and accept or reject it.

## Connecting

Scriptwright's tools come from its MCP server:

- **Desktop editor (live).** While Scriptwright is open it serves the open script at
  http://127.0.0.1:7331/mcp (the port shows under AI › Connect an AI App). Edits appear in the editor
  as suggestions the writer reviews.
  - Claude Code: `claude mcp add --scope user --transport http scriptwright-live http://127.0.0.1:7331/mcp`
  - Codex: add to ~/.codex/config.toml
    ```toml
    [mcp_servers.scriptwright]
    url = "http://127.0.0.1:7331/mcp"
    ```
- **Without the editor.** `node dist/mcp/server.js [script.fountain]` serves files directly over stdio.
  Set SCRIPTWRIGHT_LIBRARY to a folder of screenplays to enable the library tools.

## Working in Scriptwright

1. Start with script_overview (scenes with numbers, pages, length in eighths and ids; main characters).
   In the desktop editor, editor_context says where the writer's cursor is and what they selected.
2. Read before you write: read_script (by scene) gives "[id] TYPE: text" lines. Ids address elements in
   every edit and stay stable, so keep using the ids you read.
3. Edit with the smallest tool that fits:
   - update_element: rewrite one line, or change its type.
   - insert: add new material (Fountain) before/after an element or at the end of a scene.
   - replace: rewrite a scene or a range of elements with Fountain.
   - delete, move_scene, rename_character for the rest.
   Pass why (one short line) with every edit: the writer sees it when reviewing.
4. Check your work: read_pages shows pages exactly as printed; check_script finds formatting problems.
   Every edit reports the page count, so keep an eye on length.
5. The writer reviews each edit as a suggestion (accept or reject). Before another pass, call
   review_feedback to see what they kept, rejected and why, and build on that.
6. Before a large rewrite, save_draft (e.g. "Before tightening act two"). compare_draft and
   restore_draft let the writer go back.
7. For reference, the writer's script library (library_search, library_examples, library_read) shows how
   produced scripts handle a format question. Use it to learn the form; never copy its text into the
   writer's script.

Do not:
- Add (MORE), (CONT'D) or CONTINUED yourself: pagination adds them.
- Number scenes by hand: Scriptwright numbers them (and keeps locked numbers like 12A).
- Rewrite more than you were asked to. If the writer asked about one line, change that line.
- Paste a whole scene back to change one word: use update_element.

## Screenplay format (Fountain)

Scriptwright stores scripts as Fountain: plain text where the layout comes from simple rules.
Write new material in Fountain; Scriptwright lays it out in industry format (Courier 12, standard
margins, about one page per minute of screen time).

Separate every element with a blank line, except dialogue blocks (cue, parenthetical, dialogue
stay together).

**Scene heading.** INT. or EXT. (or INT./EXT.), the location, a dash, the time of day:
    INT. KITCHEN - NIGHT
    EXT. HIGHWAY - CONTINUOUS
  Use the same location name every time a place returns. Times: DAY, NIGHT, MORNING, EVENING,
  CONTINUOUS, LATER, MOMENTS LATER. A heading that doesn't start with INT./EXT. needs a leading
  period: .FLASHBACK - THE WEDDING

**Action.** Present tense, what we see and hear. Short paragraphs (three or four lines at most);
  a new paragraph for each new beat or image. Introduce a character in CAPS the first time they
  appear, with an age and a quick, vivid detail: MARA (40s), coat still buttoned, waits.
  Sounds that matter can be in caps (a GUNSHOT). No camera directions unless they're essential.

**Character cue.** The speaker's name in caps on its own line, then their dialogue on the next line:
    MARA
    You're late.
  Extensions go in parentheses after the name: (V.O.) voice-over, (O.S.) off screen, (O.C.)
  off camera, (PRE-LAP). Never write (CONT'D); Scriptwright adds it. A name that isn't all caps,
  or contains odd characters, needs a leading @: @McCLANE

**Parenthetical.** A brief direction for how a line is said or a small action, lowercase, in
  parentheses on its own line between the cue and the dialogue (or between two lines of dialogue):
    MARA
    (not looking up)
    You're late.
  Keep them rare and short. Anything bigger than a gesture is action.

**Dialogue.** Plain text under the cue (or parenthetical). Write how people talk. Several
  paragraphs of one speech stay in one dialogue block; break a long speech with action instead.

**Transition.** Caps, ending in TO:, on its own line: CUT TO:, SMASH CUT TO:, MATCH CUT TO:,
  DISSOLVE TO:. FADE OUT. and others need a leading >:  > FADE OUT.
  Use them sparingly: a new scene heading already implies a cut. FADE IN: opens a script.

**Dual dialogue.** Two characters speaking at once: add ^ after the second cue.
    MARA
    Where were you?

    JONAH ^
    I can explain.

**Centered text.** > THE END <

**Shots.** A shot in caps on its own line (CLOSE ON THE LETTER, ANGLE ON, POV, INSERT - THE
  NOTE). Use only when the shot carries story.

**Common constructions.**
- Montage / series of shots: a heading-like line, lettered or dashed beats, and an end line:
    .MONTAGE - MARA SEARCHES THE CITY
    - Mara shows the photo to a cab driver. He shakes his head.
    - Rain on a bus-stop poster. Mara's reflection.
    END MONTAGE.
- Intercut (phone calls, parallel action): establish both locations with their own headings,
  then: INTERCUT - MARA'S KITCHEN / JONAH'S CAR  and continue the dialogue without new headings.
- On-screen text: SUPER: "Three years later" (or TITLE CARD:) as action.
- Flashback: a heading like INT. CHAPEL - DAY (FLASHBACK), then a normal heading when we return
  (INT. KITCHEN - NIGHT (PRESENT DAY)).
- Lyrics: start each sung line with ~ .

**Emphasis.** *italic*, **bold**, _underline_ (use rarely). Notes for the writer: [[like this]]
  (never printed). Sections (# Act One) and synopses (= one line) organise the outline and don't print.
  A forced page break is a line with === .

**Title page** (title_page tool): Title, Credit (Written by), Author, Source, Draft date, Contact.

**Length.** One page is about a minute. Scene lengths are measured in eighths of a page;
  a scene of 1 3/8 pages runs about a minute and twenty seconds. Most features run 90-120 pages.
