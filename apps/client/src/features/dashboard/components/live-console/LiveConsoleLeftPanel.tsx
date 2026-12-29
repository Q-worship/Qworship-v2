import { BookOpen, Music, X, Mic, MicOff, Quote, Sparkles } from "lucide-react";
import qworshipLogo from "@assets/Group 1_1753843572404.png";
import { useLiveConsoleStore } from "../../hooks/useLiveConsoleStore";
import { InlineBibleBrowser } from "../InlineBibleBrowser";
import { InlineSongBrowser } from "../InlineSongBrowser";
import { useHandsfreeBibleContext } from "../../providers/HandsfreeBibleProvider";
import { useRef, useEffect } from "react";
import { useHFBStore } from "../../hooks/useHFBStore";
import { useBibleProjectionStore } from "@/stores/useBibleProjectionStore";
import { HFBQuoteSuggestionPill } from "./HFBQuoteSuggestionPill"; // QUOTE MODE (trial)
import { HFBContextualSuggestions } from "./HFBContextualSuggestions"; // CONTEXTUAL MODE

interface LeftPanelProps {
  bibleProps: any;
  songProps: any;
  liveWindow: Window | null;
}

export function LiveConsoleLeftPanel({ bibleProps, songProps, liveWindow }: LeftPanelProps) {
  const store = useLiveConsoleStore();
  
  // Consume singleton HFB instance from provider (prevents duplicate WebSockets and audio streams)
  const hfb = useHandsfreeBibleContext();

  const hfbStore = useHFBStore();
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const detectedEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll transcript
  useEffect(() => {
    if (transcriptEndRef.current) {
      // Interim text can update several times per second. Instant scrolling
      // avoids a queue of smooth-scroll animations falling behind speech.
      transcriptEndRef.current.scrollIntoView({
        behavior: "auto",
        block: "nearest",
      });
    }
  }, [hfbStore.hfbTranscriptLines, hfbStore.hfbCurrentPartial]);

  // Auto-scroll detections
  useEffect(() => {
    if (detectedEndRef.current) {
      detectedEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [hfbStore.hfbDetectedVerses]);

  const handleBibleMode = () => {
    if (store.leftPanelTab === 'hfb') hfb.closeHandsfreeBible();
    store.setIsBibleMode(true);
    store.setIsSongMode(false);
    store.setLeftPanelTab(null);
    void bibleProps.openBibleMode?.();
  };
  const handleSongMode = () => {
    if (store.leftPanelTab === 'hfb') hfb.closeHandsfreeBible();
    store.setIsSongMode(true);
    store.setIsBibleMode(false);
    store.setLeftPanelTab(null);
  };

  return (
    <div 
      className="flex flex-col bg-[#0a0a12] border-r border-gray-800 shrink-0 overflow-hidden" 
      style={{ width: store.leftPanelTab === 'on-screen-bible' ? '640px' : '360px' }}
    >
      
      {/* Default Navigation Buttons (when no panel dominates) */}
      {store.leftPanelTab === null && (
        <div className="px-3 pt-3 pb-2 flex gap-2 shrink-0">
          <button
            onClick={handleBibleMode}
            className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-[#a5b4fc] text-xs font-semibold transition-colors"
            style={store.isBibleMode
              ? { background: '#1e1b4b', border: '1px solid rgba(99,102,241,0.8)', boxShadow: '0 0 12px rgba(99,102,241,0.35)' }
              : { background: '#0d1020', border: '1px solid rgba(99,102,241,0.45)', boxShadow: '0 0 8px rgba(99,102,241,0.18)' }}
          >
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            Bible
          </button>
          <button
            onClick={() => store.setLeftPanelTab('hfb')}
            className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-[#d4b0f0] text-xs font-semibold transition-colors"
            style={{ background: 'linear-gradient(135deg,#1e0a2e,#150820)', border: '1px solid rgba(224,64,251,0.45)', boxShadow: '0 0 10px rgba(224,64,251,0.18)' }}
          >
            <img src={qworshipLogo} alt="" className="h-4 w-auto shrink-0 object-contain" />
            HFB
          </button>
          <button
            onClick={handleSongMode}
            className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-[#7dd3fc] text-xs font-semibold transition-colors"
            style={store.isSongMode
              ? { background: '#0c2340', border: '1px solid rgba(56,189,248,0.85)', boxShadow: '0 0 12px rgba(56,189,248,0.35)' }
              : { background: '#0d1020', border: '1px solid rgba(56,189,248,0.4)', boxShadow: '0 0 8px rgba(56,189,248,0.14)' }}
          >
            <Music className="w-3.5 h-3.5 shrink-0" />
            Songs
          </button>
        </div>
      )}

      {/* Default Tab Area -> Bible OR Songs */}
      {store.leftPanelTab === null && store.isBibleMode && (
        <InlineBibleBrowser {...bibleProps} />
      )}

      {store.leftPanelTab === null && store.isSongMode && (
        <InlineSongBrowser {...songProps} />
      )}

      {store.leftPanelTab === null && !store.isBibleMode && !store.isSongMode && (
        <div className="flex flex-col flex-1 p-4">
          <p className="text-[10px] text-gray-500">Select an item to get started</p>
          <div className="mt-4 flex-1 flex items-center justify-center border-2 border-dashed border-gray-800 rounded-lg">
            <span className="text-gray-600 text-xs text-center px-4">
              Click Bible or Songs above to load content
            </span>
          </div>
        </div>
      )}

      {/* Hands-Free Bible Panel */}
      {store.leftPanelTab === 'hfb' && (
        <div className="flex flex-col h-full bg-[#0a0a12] w-full border-r border-gray-800 shadow-2xl">
          <div className="px-3 py-2 bg-[#0d0d1a] border-b border-gray-800 shrink-0 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <img src={qworshipLogo} alt="" className="h-4 w-auto object-contain" />
              <div className="flex flex-col">
                <span className="text-[11px] font-bold tracking-widest uppercase text-purple-300">Hands-Free Bible</span>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <div className={`w-1.5 h-1.5 rounded-full ${
                    hfb.isListeningMode || hfbStore.hfbConnectionStatus === 'ready' ? 'bg-emerald-500' :
                    hfbStore.hfbConnectionStatus === 'disconnected' ? 'bg-red-500' : 'bg-gray-600'
                  }`} />
                  <span className={`text-[8px] font-bold uppercase tracking-tight ${
                    hfb.isListeningMode || hfbStore.hfbConnectionStatus === 'ready' ? 'text-emerald-500/80' :
                    hfbStore.hfbConnectionStatus === 'disconnected' ? 'text-red-500/80' : 'text-gray-600'
                  }`}>
                    {hfb.isListeningMode
                      ? 'Listening'
                      : hfb.microphoneStatus === 'Hours used up'
                      ? 'Hours used up'
                      : hfbStore.hfbConnectionStatus === 'ready'
                      ? 'Ready'
                      : hfbStore.hfbConnectionStatus === 'disconnected'
                      ? 'Unavailable'
                      : 'Idle'}
                    {hfbStore.hfbLastLatencyMs !== null
                      ? ` · ${hfbStore.hfbLastLatencyMs}ms ${hfbStore.hfbLastLatencySource === 'client-ram' ? 'RAM' : ''}`
                      : ''}
                  </span>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5">

              <button
                onClick={hfb.toggleMicrophone}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[10px] font-bold uppercase tracking-wide transition-all ${
                  hfb.isListeningMode
                    ? 'bg-red-500/20 text-red-400 border border-red-600/40'
                    : 'bg-purple-900/30 text-purple-300 border border-purple-700/40'
                }`}
              >
                {hfb.isListeningMode ? <MicOff className="w-3 h-3" /> : <Mic className="w-3 h-3" />}
                {hfb.isListeningMode ? 'Stop' : 'Listen'}
              </button>
              <button
                onClick={() => { hfb.closeHandsfreeBible(); store.setLeftPanelTab(null); }}
                className="text-gray-600 hover:text-gray-300 transition-colors p-1 rounded"
                title="Exit Hands-Free Bible"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          
          {/* Mode-switch nav — lets user exit HFB or switch to Bible/Song without losing toolbar */}
          <div className="px-3 py-1.5 bg-[#08080f] border-b border-gray-800/60 shrink-0 flex items-center gap-1">
            <button
              onClick={handleBibleMode}
              className="flex items-center gap-1 px-2 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wider text-gray-500 hover:text-gray-300 hover:bg-white/5 transition-all"
            >
              <BookOpen className="w-2.5 h-2.5" />
              Bible
            </button>
            <button
              onClick={() => {}}
              className="flex items-center gap-1 px-2 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wider bg-purple-900/40 text-purple-300 border border-purple-700/50 transition-all"
            >
              <Mic className="w-2.5 h-2.5" />
              HFB
            </button>
            <button
              onClick={handleSongMode}
              className="flex items-center gap-1 px-2 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wider text-gray-500 hover:text-gray-300 hover:bg-white/5 transition-all"
            >
              <Music className="w-2.5 h-2.5" />
              Song
            </button>

            {/* QUOTE MODE (trial): HFB sub-mode toggle */}
            <div
              className="ml-auto flex items-center rounded border border-gray-800 bg-[#0d0d1a] p-0.5"
              title="Reference: project spoken references. Quote: suggest verses the speaker is quoting. Context: also suggest verses about what the speaker is discussing. Nothing projects without you."
            >
              <button
                onClick={() => hfbStore.setHfbSubMode('reference')}
                className={`px-1.5 py-0.5 rounded text-[8px] font-bold uppercase tracking-wider transition-all ${
                  hfbStore.hfbSubMode === 'reference'
                    ? 'bg-purple-900/50 text-purple-200'
                    : 'text-gray-600 hover:text-gray-400'
                }`}
              >
                Ref
              </button>
              <button
                onClick={() => hfbStore.setHfbSubMode('quote')}
                className={`flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[8px] font-bold uppercase tracking-wider transition-all ${
                  hfbStore.hfbSubMode === 'quote'
                    ? 'bg-[#0DCC85]/20 text-[#0DCC85]'
                    : 'text-gray-600 hover:text-gray-400'
                }`}
              >
                <Quote className="w-2 h-2" />
                Quote
              </button>
              {/* CONTEXTUAL MODE: a switch inside Quote, so both engines listen
                  at once. Absent outside it, where it would do nothing. */}
              {hfbStore.hfbSubMode === 'quote' && (
                <button
                  onClick={() => hfbStore.setHfbContextEnabled(!hfbStore.hfbContextEnabled)}
                  aria-pressed={hfbStore.hfbContextEnabled}
                  className={`ml-0.5 flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[8px] font-bold uppercase tracking-wider transition-all ${
                    hfbStore.hfbContextEnabled
                      ? 'bg-[#A78BFA]/20 text-[#A78BFA]'
                      : 'text-gray-600 hover:text-gray-400'
                  }`}
                >
                  <Sparkles className="w-2 h-2" />
                  {hfbStore.hfbContextEnabled ? 'Context on' : '+ Context'}
                </button>
              )}
            </div>
          </div>

          {/* LIVE TRANSCRIPT */}
          <div className="flex flex-col border-b border-gray-800/60 shrink-0" style={{ height: '150px' }}>
            <div className="px-3 py-1.5 shrink-0 bg-[#080810] border-b border-gray-800/40 flex items-center justify-between">
              <span className="text-[9px] font-bold tracking-widest uppercase text-gray-600">Live Transcript</span>
              {hfb.isListeningMode && (
                <div className="flex items-center gap-1">
                  <div className="w-1.5 h-1.5 rounded-full bg-red-400 animate-pulse" />
                  <span className="text-[8px] text-red-400 font-semibold">WEB</span>
                </div>
              )}
            </div>
            <div className="flex-1 overflow-y-auto px-3 py-2 space-y-1.5 bible-nav-scroll">
              {hfbStore.hfbTranscriptLines.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full gap-1.5 text-center">
                  <MicOff className="w-4 h-4 text-gray-700" />
                  <p className="text-[9px] text-gray-700 italic">
                    {hfb.isListeningMode ? 'Listening...' : 'Press Listen to begin'}
                  </p>
                </div>
              ) : (
                hfbStore.hfbTranscriptLines.map((line, idx) => {
                  const isLatest = idx === hfbStore.hfbTranscriptLines.length - 1;
                  const looksLikeRef = /\b\d+:\d+|\bchapter\b|\bverse\b/i.test(line.text);
                  return (
                    <div key={line.id} className={`flex gap-1.5 items-start ${isLatest ? 'pl-1.5 border-l-2 border-cyan-500/50 -ml-0.5' : ''}`}>
                      <span className="text-[8px] text-gray-700 shrink-0 mt-0.5 whitespace-nowrap">{line.ts}</span>
                      <span className={`text-[10px] leading-snug ${
                        isLatest
                          ? 'text-white/90 font-medium'
                          : looksLikeRef
                            ? 'text-purple-400 italic'
                            : 'text-gray-400'
                      }`}>
                        {line.text}
                      </span>
                    </div>
                  );
                })
              )}
              {hfbStore.hfbCurrentPartial && (
                <div className="flex flex-col gap-1.5 pl-2 border-l-2 border-cyan-500/50 -ml-0.5 bg-cyan-950/10 py-1 rounded-r">
                  <div className="flex gap-1.5 items-start flex-wrap">
                    <span className="text-[8px] font-bold text-cyan-500 shrink-0 mt-0.5 whitespace-nowrap tracking-wider">LIVE</span>
                    <div className="text-[10px] leading-snug flex flex-wrap items-center gap-1">
                      {hfbStore.hfbLiveTokens?.committedText && (
                        <span className="text-gray-500 font-normal">
                          {hfbStore.hfbLiveTokens.committedText}
                        </span>
                      )}
                      {hfbStore.hfbLiveTokens?.candidate && (
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold border shadow-sm ${
                            hfbStore.hfbLiveTokens.candidate.status === "executed"
                              ? hfbStore.hfbLiveTokens.candidate.type === "reference"
                                ? "bg-emerald-950/80 text-emerald-300 border-emerald-500/60 shadow-emerald-900/30"
                                : hfbStore.hfbLiveTokens.candidate.type === "navigation"
                                  ? "bg-cyan-950/80 text-cyan-300 border-cyan-500/60 shadow-cyan-900/30"
                                  : "bg-purple-950/80 text-purple-300 border-purple-500/60 shadow-purple-900/30"
                              : "bg-amber-950/80 text-amber-300 border-amber-500/60 animate-pulse shadow-amber-900/30"
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              hfbStore.hfbLiveTokens.candidate.status === "executed"
                                ? hfbStore.hfbLiveTokens.candidate.type === "reference"
                                  ? "bg-emerald-400"
                                  : hfbStore.hfbLiveTokens.candidate.type === "navigation"
                                    ? "bg-cyan-400"
                                    : "bg-purple-400"
                                : "bg-amber-400"
                            }`}
                          />
                          {hfbStore.hfbLiveTokens.candidate.type === "reference"
                            ? "📖 "
                            : hfbStore.hfbLiveTokens.candidate.type === "navigation"
                              ? "⚡ "
                              : "🌐 "}
                          {hfbStore.hfbLiveTokens.candidate.label}
                        </span>
                      )}
                      <span className="text-cyan-200 italic font-medium">
                        {hfbStore.hfbLiveTokens?.liveTailText !== undefined
                          ? hfbStore.hfbLiveTokens.liveTailText
                          : hfbStore.hfbCurrentPartial}
                      </span>
                    </div>
                  </div>
                  {hfbStore.hfbCurrentPartialReferences && hfbStore.hfbCurrentPartialReferences.length > 0 && (
                    <div className="flex flex-wrap gap-1 ml-5">
                      {hfbStore.hfbCurrentPartialReferences.map((ref, idx) => (
                        <span key={idx} className="inline-flex items-center gap-1 bg-purple-900/70 text-purple-200 border border-purple-500/50 text-[9px] font-bold px-1.5 py-0.5 rounded shadow-sm animate-pulse">
                          <span className="w-1.5 h-1.5 bg-purple-400 rounded-full" />
                          {ref.formatted}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div ref={transcriptEndRef} />
            </div>
          </div>

          {/* DETECTED VERSES */}
          <div className="flex flex-col border-b border-gray-800/60" style={{ flex: '1 1 0', minHeight: 0, overflow: 'hidden' }}>
            <div className="px-3 py-1.5 shrink-0 bg-[#080810] border-b border-gray-800/40 flex items-center justify-between">
              <span className="text-[9px] font-bold tracking-widest uppercase text-gray-600">
                Detected Verses{hfbStore.hfbDetectedVerses.length > 0 ? ` (${hfbStore.hfbDetectedVerses.length})` : ''}
              </span>
              {hfbStore.hfbDetectedVerses.length > 0 && (
                <button
                  onClick={() => { hfbStore.setHfbDetectedVerses([]); hfbStore.setHfbCurrentProjected(null); }}
                  className="text-[8px] text-gray-700 hover:text-red-400 transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
            {/* QUOTE MODE (trial): one pill the operator confirms, with CONTEXTUAL
                MODE's three under it when switched on. Scrolls within itself, so
                both at once cannot push the detected verses out of reach. */}
            {hfbStore.hfbSubMode === 'quote' && (
              <div className="px-2 pt-1.5 shrink-0 max-h-[75%] overflow-y-auto bible-nav-scroll space-y-1.5">
                <HFBQuoteSuggestionPill
                  onConfirm={() => { void hfb.confirmQuoteSuggestion(); }}
                  onDismiss={hfb.dismissQuoteSuggestion}
                />
                {hfbStore.hfbContextEnabled && (
                  <HFBContextualSuggestions
                    onProject={(verse) => { void hfb.projectContextualSuggestion(verse); }}
                    onDismiss={hfb.dismissContextualSuggestions}
                  />
                )}
              </div>
            )}
            <div className="flex-1 overflow-y-auto bible-nav-scroll px-2 py-1.5 space-y-1">
              {hfbStore.hfbDetectedVerses.length === 0 ? (
                <p className="text-[10px] text-gray-700 italic px-1">No verses detected yet</p>
              ) : (
                [...hfbStore.hfbDetectedVerses].reverse().map((v) => (
                  <div
                    key={v.id}
                    onClick={() => {
                      // Fire projection and update store
                      if (liveWindow) {
                        liveWindow.postMessage({
                          type: "BIBLE_VERSE_DISPLAY",
                          data: { book: v.book, chapter: v.chapter, verse: v.verseNum, text: v.verseText, version: v.version, reference: v.reference }
                        }, window.location.origin);
                      }
                      hfbStore.setHfbCurrentProjected({ reference: v.reference, text: v.verseText, version: v.version });
                      useBibleProjectionStore.getState().setVerse({
                        book: v.book, chapter: v.chapter, verse: v.verseNum,
                        text: v.verseText, version: v.version,
                        [v.version.toLowerCase()]: v.verseText,
                      }, v.reference, v.version);
                      hfbStore.setHfbDetectedVerses(prev => prev.map(d => ({ ...d, isActive: d.id === v.id })));
                      hfbStore.fetchHFBChapter(v.book, v.chapter, v.version, v.verseNum);
                    }}
                    className={`px-2.5 py-2 rounded-lg cursor-pointer transition-all ${
                      v.isActive
                        ? 'bg-cyan-950/40 border border-cyan-800/50'
                        : 'bg-[#0d0d1a] border border-gray-800/50 hover:border-gray-700'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-0.5">
                      <span className={`text-[11px] font-bold ${v.isActive ? 'text-cyan-300' : 'text-purple-300'}`}>{v.reference}</span>
                      <span className={`text-[8px] font-semibold ${v.isActive ? 'text-cyan-600' : 'text-gray-700'}`}>{v.version}</span>
                    </div>
                    <p className="text-[10px] text-gray-500 leading-snug line-clamp-2">{v.verseText}</p>
                    {v.isActive && (
                      <div className="mt-1 flex items-center gap-1">
                        <div className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse shrink-0" />
                        <span className="text-[8px] text-cyan-600 font-semibold uppercase tracking-wider">Live</span>
                      </div>
                    )}
                  </div>
                ))
              )}
              <div ref={detectedEndRef} />
            </div>
          </div>
        </div>
      )}

      {/* Detailed On-Screen Bible Panel Toggle */}
      {store.leftPanelTab === 'on-screen-bible' && (
        <div className="flex flex-col h-full bg-[#0a0a12] w-full border-r border-gray-800 shadow-2xl">
           {/* Nav buttons — always accessible even when Bible panel is open */}
           <div className="px-3 pt-3 pb-2 flex gap-2 shrink-0 bg-[#0d0d1a]">
             <button
               onClick={() => store.setLeftPanelTab(null)}
               className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-[#a5b4fc] text-xs font-semibold transition-colors"
               style={{ background: '#0d1020', border: '1px solid rgba(99,102,241,0.45)', boxShadow: '0 0 8px rgba(99,102,241,0.18)' }}
             >
               <BookOpen className="w-3.5 h-3.5 shrink-0" />
               Bible
             </button>
             <button
               onClick={() => store.setLeftPanelTab('hfb')}
               className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-[#d4b0f0] text-xs font-semibold transition-colors"
               style={{ background: 'linear-gradient(135deg,#1e0a2e,#150820)', border: '1px solid rgba(224,64,251,0.45)', boxShadow: '0 0 10px rgba(224,64,251,0.18)' }}
             >
               <img src={qworshipLogo} alt="" className="h-4 w-auto shrink-0 object-contain" />
               Bible
             </button>
             <button
               onClick={handleSongMode}
               className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-[#7dd3fc] text-xs font-semibold transition-colors"
               style={store.isSongMode
                 ? { background: '#0c2340', border: '1px solid rgba(56,189,248,0.85)', boxShadow: '0 0 12px rgba(56,189,248,0.35)' }
                 : { background: '#0d1020', border: '1px solid rgba(56,189,248,0.4)', boxShadow: '0 0 8px rgba(56,189,248,0.14)' }}
             >
               <Music className="w-3.5 h-3.5 shrink-0" />
               Songs
             </button>
             <button
               onClick={() => store.setLeftPanelTab(null)}
               className="text-gray-600 hover:text-gray-300 transition-colors p-1.5 rounded shrink-0"
               title="Close panel"
             >
               <X className="w-3.5 h-3.5" />
             </button>
           </div>

           <div className="flex-1 overflow-hidden">
              <InlineBibleBrowser {...bibleProps} />
           </div>
        </div>
      )}

    </div>
  );
}
