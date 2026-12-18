import { Router } from "express";
import { protect, requireProductAccess } from "../auth/auth.middleware.js";
import { requireFeature } from "../billing/capability.middleware.js";
import {
  listSermons,
  getSermon,
  createSermon,
  updateSermon,
  deleteSermon,
  generateSermonManuscript,
  saveManuscript,
  useDraft,
  getManuscriptTemplate,
  saveManuscriptTemplate,
} from "./sermons.controller.js";

export const sermonsRouter = Router();

/**
 * Two halves, gated differently, because capture does not follow the plan.
 *
 * Hands-free Bible records the transcript for EVERY church, free and trial
 * included — `SermonRecorder` is built for every authenticated socket. While
 * this whole module was `requireFeature("sermons")`, that meant a free church's
 * sermons were stored and that church could not read, export or delete them.
 * Holding somebody's words where they cannot reach them is not a plan
 * boundary, it is a defect.
 *
 * So a church's OWN transcripts are free: list, read, retitle, delete. What
 * Standard buys is the manuscript tooling — the AI generation that costs us
 * money per sermon, its drafts and its template — plus pasting in transcripts
 * recorded elsewhere, which exists only to feed it.
 */
sermonsRouter.use(protect, requireProductAccess);

// ── A church's own transcripts: every plan ───────────────────────────────────
sermonsRouter.get("/", listSermons);

// ── Manuscripts: Standard ────────────────────────────────────────────────────
// The template routes stay above "/:id" so "template" is not read as a sermon
// id. Each route carries its own gate rather than being split into a second
// router, which would have to be mounted before "/:id" for the same reason.
sermonsRouter.get("/template", requireFeature("sermons"), getManuscriptTemplate);
sermonsRouter.put("/template", requireFeature("sermons"), saveManuscriptTemplate);
sermonsRouter.post("/", requireFeature("sermons"), createSermon);
sermonsRouter.post("/:id/generate", requireFeature("sermons"), generateSermonManuscript);
sermonsRouter.put("/:id/manuscript", requireFeature("sermons"), saveManuscript);
sermonsRouter.post("/:id/drafts/:draftId/use", requireFeature("sermons"), useDraft);

// ── The rest of a church's own transcripts: every plan ───────────────────────
sermonsRouter.get("/:id", getSermon);
sermonsRouter.patch("/:id", updateSermon);
sermonsRouter.delete("/:id", deleteSermon);
