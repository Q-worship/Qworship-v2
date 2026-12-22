import { Request, Response } from 'express';
import { BibleService } from './bible.service.js';
import type { BibleReference } from './bible.service.js';
import { BibleVerse, BibleTranslation } from './bible.model.js';
import {
  BIBLE_TRANSLATIONS,
  BIBLE_VERSION_KEYS,
  isBibleVersionCode,
} from './bible-translations.js';
import { getCanonicalBibleCoordinates } from './bible-admin.service.js';
import { normalizeBookName } from './handsfreeBible/index.js';

export const searchBible = async (req: Request, res: Response) => {
  try {
    const reference = req.query.reference as string;
    const version = (req.query.version as string) || 'kjv';

    if (!reference) {
      return res.status(400).json({ success: false, message: 'Reference is required' });
    }

    // Try to parse the reference using the service
    const parsedRef = BibleService.parseVoiceCommandOptimized(reference);

    let searchReference: BibleReference | null = null;

    if (parsedRef && parsedRef.parsedReference) {
      searchReference = parsedRef.parsedReference;
      searchReference.version = (version as any) || 'kjv';
    } else {
      // Fallback manual parsing if voice parser fails on strict strings
      const basicMatch = reference.match(/^([1-3]?\s*[a-zA-Z]+)\s+(\d+)(?:[:\s]+(\d+)(?:[-](\d+))?)?$/);
      if (basicMatch) {
         searchReference = {
             book: basicMatch[1].trim(),
             chapter: parseInt(basicMatch[2]),
             verseStart: basicMatch[3] ? parseInt(basicMatch[3]) : 1,
             verseEnd: basicMatch[4] ? parseInt(basicMatch[4]) : undefined,
             version: (version as any) || 'kjv'
         };
      }
    }

    if (!searchReference) {
      return res.status(400).json({ success: false, message: 'Invalid reference format' });
    }

    const result = await BibleService.searchBible(searchReference);
    
    if (result && result.verses.length > 0) {
      // Map the internal structure to the old NextJS API interface expected by the React components
      const requestedVersion = (searchReference.version || 'kjv').toLowerCase();
      
      const mappedVerses = result.verses.map(v => ({
        number: v.verse,
        text: String((v as any)[requestedVersion] || '').trim(),
      }));
      const availableVerses = mappedVerses.filter(verse => verse.text);
      if (!availableVerses.length) {
        return res.status(422).json({
          success: false,
          code: 'TRANSLATION_TEXT_MISSING',
          message: `${requestedVersion.toUpperCase()} text is missing for ${result.formattedReference}`,
        });
      }

      const passage = {
         reference: result.formattedReference,
         version: result.version || requestedVersion.toUpperCase(),
         verses: availableVerses,
         missingVerses: mappedVerses.filter(verse => !verse.text).map(verse => verse.number),
         book: result.book,
         chapter: result.chapter
      };

      return res.json({ success: true, passage });
    } else {
      return res.status(404).json({ success: false, message: 'Verses not found' });
    }
  } catch (error) {
    console.error('Bible Search Error:', error);
    res.status(500).json({ success: false, message: 'Server Error' });
  }
};

/**
 * QC63 — Updated handleVoiceCommand
 *
 * Handles two call patterns:
 *
 * Pattern A — Text-only lookup (legacy):
 *   { text: "John 3:16" }
 *   → Parses text, fetches verse, returns { success, result }
 *
 * Pattern B — Navigation with context (from executeNavigation in useHandsfreeBible.ts):
 *   {
 *     text: "Next verse",
 *     commandType: "verse_change" | "chapter_change" | "jump_to_verse" | ...,
 *     direction: "next" | "previous",
 *     targetVerse: 10,          // for jump_to_verse
 *     currentBook: "John",
 *     currentChapter: 3,
 *     currentVerse: 16,
 *     currentVersion: "kjv"
 *   }
 *   → Computes new verse from context, fetches it, returns { success, result }
 *
 * The client's handleBibleMatch() expects { success: true, result: BibleSearchResult }.
 */
export const handleVoiceCommand = async (req: Request, res: Response) => {
  try {
    const {
      text,
      context,
      // Navigation context fields sent by executeNavigation()
      commandType: reqCommandType,
      direction,
      targetChapter,
      targetVerse,
      currentBook,
      currentChapter,
      currentVerse,
      currentVersion,
    } = req.body;

    // ── Pattern B: Navigation command with current context ─────────────────
    // When the client already knows the commandType and current verse context,
    // compute the new verse directly without re-parsing the text.
    if (
      reqCommandType &&
      reqCommandType !== 'lookup' &&
      currentBook &&
      currentChapter != null &&
      currentVerse != null
    ) {
      const book = currentBook as string;
      const chapter = parseInt(currentChapter);
      const verse = parseInt(currentVerse);
      const version = ((currentVersion as string) || 'kjv').toLowerCase();

      if (reqCommandType === 'verse_change') {
        const result = await BibleService.navigateAdjacentVerse({
          book,
          chapter,
          verseStart: verse,
          version: version as any,
        }, direction === 'next' ? 'next' : 'previous');
        return result
          ? res.json({ success: true, result, commandType: reqCommandType })
          : res.json({ success: false, error: 'No adjacent verse found', commandType: reqCommandType });
      }

      let newVerseStart: number;
      let navigationChapter = chapter;

      if (reqCommandType === 'jump_to_verse') {
        newVerseStart = parseInt(targetVerse) || verse;
      } else if (reqCommandType === 'jump_to_chapter_verse') {
        const newChapter = parseInt(targetChapter);
        newVerseStart = parseInt(targetVerse);
        if (!newChapter || !newVerseStart) {
          return res.json({
            success: false,
            error: 'A valid chapter and verse are required',
            commandType: reqCommandType,
          });
        }
        const ref: BibleReference = {
          book,
          chapter: newChapter,
          verseStart: newVerseStart,
          version: version as any,
        };
        const result = await BibleService.searchBible(ref);
        if (result && result.verses.length > 0) {
          return res.json({ success: true, result, commandType: reqCommandType });
        }
        return res.json({ success: false, error: 'Verse not found', commandType: reqCommandType });
      } else if (reqCommandType === 'chapter_change') {
        // Chapter navigation — keep verse 1 of next/previous chapter
        const newChapter = direction === 'next' ? chapter + 1 : Math.max(1, chapter - 1);
        const ref: BibleReference = {
          book,
          chapter: newChapter,
          verseStart: 1,
          version: version as any,
        };
        const result = await BibleService.searchBible(ref);
        if (result && result.verses.length > 0) {
          return res.json({ success: true, result, commandType: reqCommandType });
        }
        return res.json({ success: false, error: 'Verse not found', commandType: reqCommandType });
      } else {
        // Unknown navigation type — fall through to text parsing
        newVerseStart = verse;
      }

      const ref: BibleReference = {
        book,
        chapter: navigationChapter,
        verseStart: newVerseStart,
        version: version as any,
      };

      console.log(`[VoiceCommand] Navigation (${reqCommandType}/${direction}): ${book} ${navigationChapter}:${newVerseStart} [${version}]`);
      let result = await BibleService.searchBible(ref);
      if (result && result.verses.length > 0) {
        return res.json({ success: true, result, commandType: reqCommandType });
      }
      return res.json({ success: false, error: 'Verse not found', commandType: reqCommandType });
    }

    // ── Pattern A: Text-based lookup (legacy path) ─────────────────────────
    if (!text) {
      return res.status(400).json({ success: false, message: 'Text is required' });
    }

    const command = BibleService.parseVoiceCommandOptimized(text);

    if (!command.parsedReference && command.commandType === 'lookup') {
      return res.json({ success: false, commandType: command.commandType, error: 'Could not parse reference' });
    }

    if (command.commandType === 'lookup' && command.parsedReference) {
      // Apply context.version if provided (overrides any version parsed from the text)
      const contextVersion = (context?.version as string)?.toLowerCase();
      if (contextVersion) {
        command.parsedReference.version = contextVersion as any;
      }
      const result = await BibleService.searchBible(command.parsedReference);
      if (result && result.verses.length > 0) {
        return res.json({ 
            success: true, 
            commandType: 'lookup',
            parsedReference: command.parsedReference,
            result,
            data: result  // legacy field kept for backward compat
        });
      } else {
        return res.json({ success: false, commandType: 'lookup', message: 'Not found' });
      }
    }

    // For non-lookup commands (navigation, version change) without context
    return res.json({
        success: true,
        commandType: command.commandType,
        parsedReference: command.parsedReference,
        actionParams: {
           direction: command.navigationDirection,
           version: command.requestedVersion
        }
    });

  } catch (error) {
    console.error('Voice Command Error:', error);
    res.status(500).json({ success: false, message: 'Server Error' });
  }
};

export const structuredSearchBible = async (req: Request, res: Response) => {
  try {
    const { book, chapter, verseStart, verseEnd, version = 'kjv' } = req.body;

    if (!book || !chapter || !verseStart) {
      console.log('Structured search 400 error. req.body:', req.body);
      return res.status(400).json({ 
        success: false, 
        message: `Book, chapter, and verseStart are required. Received: ${JSON.stringify(req.body)}`
      });
    }

    const reference: BibleReference = {
      book,
      chapter: parseInt(chapter),
      verseStart: parseInt(verseStart),
      verseEnd: verseEnd ? parseInt(verseEnd) : undefined,
      version: (version as any) || 'kjv'
    };

    const result = await BibleService.searchBible(reference);

    if (result && result.verses.length > 0) {
      const requestedVersion = String(reference.version || 'kjv').toLowerCase();
      const availableVerses = result.verses.filter((verse: any) =>
        String(verse[requestedVersion] || '').trim(),
      );
      if (!availableVerses.length) {
        return res.status(422).json({
          success: false,
          code: 'TRANSLATION_TEXT_MISSING',
          message: `${requestedVersion.toUpperCase()} text is missing for this reference`,
        });
      }
      return res.json({
        success: true,
        result: {
          ...result,
          verses: availableVerses,
          missingVerses: result.verses
            .filter((verse: any) => !String(verse[requestedVersion] || '').trim())
            .map(verse => verse.verse),
        },
      });
    } else {
      return res.status(404).json({ success: false, message: 'Bible reference not found' });
    }
  } catch (error) {
    console.error('Bible Structured Search Error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

export const exportBibleVersion = async (req: Request, res: Response) => {
  try {
    const version = (req.params.version || 'kjv').toLowerCase();

    if (!isBibleVersionCode(version)) {
      return res.status(400).json({ success: false, message: 'Invalid version specified' });
    }

    // MongoDB is the authoritative source so admin corrections are immediately
    // reflected in offline exports instead of being shadowed by bundled JSON.
    const verses = await BibleVerse.find(
      { [version]: { $exists: true, $nin: ['', null] } },
      { bookName: 1, chapter: 1, verse: 1, [version]: 1, _id: 0 }
    ).sort({ bookName: 1, chapter: 1, verse: 1 }).lean();

    const canonical = getCanonicalBibleCoordinates();
    const payloadByCoordinate = new Map<string, any>();
    for (const v of verses as any[]) {
      const book = normalizeBookName(v.bookName)?.name || v.bookName;
      const coordinate = `${book}|${v.chapter}|${v.verse}`;
      if (!canonical.has(coordinate)) continue;
      payloadByCoordinate.set(coordinate, {
        book,
        chapter: v.chapter,
        verse: v.verse,
        text: v[version] || '',
        version,
      });
    }
    const payload = [...payloadByCoordinate.values()];

    const translation = await BibleTranslation.findOne({ code: version }, { revision: 1 }).lean();
    return res.json({
      success: true,
      version,
      revision: (translation as any)?.revision || 1,
      total: payload.length,
      verses: payload,
    });
  } catch (error) {
    console.error('Bible Export Error:', error);
    return res.status(500).json({ success: false, message: 'Failed to export bible translation' });
  }
};

export const getBibleRevisions = async (_req: Request, res: Response) => {
  const translations = await BibleTranslation.find({}, { code: 1, revision: 1, _id: 0 }).lean();
  const revisions: Record<string, number> = {};
  for (const version of BIBLE_VERSION_KEYS) revisions[version] = 1;
  translations.forEach((item: any) => { revisions[item.code] = item.revision || 1; });
  return res.json({ success: true, revisions });
};

export const getBibleTranslations = async (_req: Request, res: Response) => {
  const stored = await BibleTranslation.find({}, {
    code: 1, revision: 1, source: 1, license: 1, lastImportedAt: 1, _id: 0,
  }).lean();
  const storedByCode = new Map(stored.map((item: any) => [item.code, item]));
  return res.json({
    success: true,
    translations: BIBLE_TRANSLATIONS.map(item => ({
      code: item.code,
      abbreviation: item.abbreviation,
      displayName: item.displayName,
      revision: (storedByCode.get(item.code) as any)?.revision || 1,
      imported: storedByCode.has(item.code),
    })),
  });
};

/**
 * Find verses by MEANING rather than by reference or wording.
 *
 * The third tier behind the Live Console's search box: "John 3:16" parses as a
 * reference, a phrase goes to keyword search, and anything else — "forgiveness",
 * "worry and anxiety", "God provides" — lands here.
 *
 * It answers with REFERENCES, not with text to project. Matching is done
 * against the KJV (the only translation embedded, for licensing reasons), but
 * the church's own version is what should reach the screen, so the client
 * loads the chapter in whatever version it is working in. The KJV text comes
 * back only so the operator can see what they are choosing between.
 *
 * Empty results are a normal answer. If nothing is embedded yet the search
 * returns none rather than erroring: a surface with nothing to search should
 * show nothing, not break, which is the same trade hours and storage make.
 */
export const topicalSearchBible = async (req: Request, res: Response) => {
  const query = typeof req.query?.q === "string" ? req.query.q : "";
  const limit = Math.min(Math.max(Number(req.query?.limit) || 8, 1), 25);
  if (!query.trim()) {
    return res.status(400).json({ success: false, error: "A search term is required" });
  }

  try {
    const { searchVersesByMeaning } = await import("./semantic/verseSearch.service.js");
    const hits = await searchVersesByMeaning(query, { limit });
    return res.json({
      success: true,
      // Scores are for ORDERING only and are deliberately not sent: a number
      // with nothing checkable behind it reads as precision the engine does
      // not have. The order is the claim.
      results: hits.map((h) => ({
        book: h.book,
        chapter: h.chapter,
        verse: h.verse,
        reference: `${h.book} ${h.chapter}:${h.verse}`,
        text: h.text,
      })),
    });
  } catch (error: any) {
    console.error("[Bible] Topical search failed:", error?.message ?? error);
    return res.status(500).json({ success: false, error: "Topical search is unavailable" });
  }
};
