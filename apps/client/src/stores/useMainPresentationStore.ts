import { create } from "zustand";
import type { LowerThirdBindingData as MainPresentationBindingData } from "@/features/lowerThird/types";
import type { BibleReferencePosition } from "@/features/dashboard/hooks/useWysiwygEditor";
import { NO_USER_FAILURE, postLtPush, type PushResult } from "@/lib/ltPush";

export interface MainPresentationSettings {
  backgroundType: "solid" | "gradient" | "media";
  backgroundValue: string;
  backgroundMediaType?: "image" | "video";
  backgroundMediaId?: string;
  backgroundMediaSource?: "user" | "cloud";
  fontColor: string;
  fontFamily: string;
  fontWeight: string;
  fontSizeMin: number;
  fontSizeMax: number;
  textAlign: "left" | "center" | "right";
  justifyContent: "flex-start" | "center" | "flex-end";
  /** Independent from the content fields above - the reference (citation) line
   *  gets its own font/color/weight/size and position, matching the split
   *  already built for Live Presentation Settings (WEB). */
  referenceFontFamily: string;
  referenceFontColor: string;
  referenceFontWeight: string;
  referenceFontSizeMin: number;
  referenceFontSizeMax: number;
  referencePosition: BibleReferencePosition;
}

export const DEFAULT_SETTINGS: MainPresentationSettings = {
  backgroundType: "solid",
  backgroundValue: "#0f0f0f",
  backgroundMediaType: undefined,
  backgroundMediaId: undefined,
  backgroundMediaSource: undefined,
  fontColor: "#ffffff",
  fontFamily: "Inter, sans-serif",
  fontWeight: "700",
  fontSizeMin: 40,
  fontSizeMax: 140,
  textAlign: "center",
  justifyContent: "center",
  // Chosen to closely reproduce today's hardcoded reference look (which was
  // opacity:0.8, font-size:0.5em, font-weight:500, always below the content)
  // so existing users see no visual jump until they customize it.
  referenceFontFamily: "Inter, sans-serif",
  referenceFontColor: "#ffffff",
  referenceFontWeight: "500",
  referenceFontSizeMin: 20,
  referenceFontSizeMax: 70,
  referencePosition: "bottom-center",
};

const STORAGE_KEY = "qworship-main-presentation";
const CHANNEL_NAME = "qworship-main-presentation-sync";

interface MainPresentationState {
  enabled: boolean;
  userId: string | null;
  settings: MainPresentationSettings;
  activeData: MainPresentationBindingData | null;
  isVisible: boolean;
  renderPageEnabled: boolean;

  setUserId: (id: string | null) => void;
  setEnabled: (enabled: boolean) => void;
  setSettings: (settings: Partial<MainPresentationSettings>) => void;
  setActiveData: (data: MainPresentationBindingData | null) => void;
  setIsVisible: (visible: boolean) => void;
  setRenderPageEnabled: (enabled: boolean) => void;

  projectScripture: (verse: string, reference: string, version: string, forUserId?: string | null) => void;
  projectLyric: (lyrics: string, sectionTitle: string, songTitle: string, forUserId?: string | null) => void;
  projectAnnouncement: (text: string, category: string, subtitle: string, forUserId?: string | null) => void;
  clearActiveData: (forUserId?: string | null) => void;
  /** Pushes the current background/typography settings together with
   *  realistic sample text and isVisible: true, so they can be verified
   *  live without an actual presentation in progress. Changing settings
   *  alone (setSettings) is not enough to show anything - the renderer
   *  requires isVisible + bindingData too. */
  previewSample: (forUserId?: string | null) => Promise<PushResult>;

  broadcastState: () => void;
  getRenderUrl: () => string;
}

function loadPersistedState() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) return JSON.parse(stored);
  } catch {}
  return {};
}

function persistState(state: Partial<MainPresentationState>) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        enabled: state.enabled,
        userId: state.userId,
        settings: state.settings,
        renderPageEnabled: state.renderPageEnabled,
      }),
    );
  } catch {}
}

let broadcastChannel: BroadcastChannel | null = null;
try {
  broadcastChannel = new BroadcastChannel(CHANNEL_NAME);
} catch {}

let _resolvedUserId: string | null = loadPersistedState().userId ?? null;

export function setMPUserIdImmediate(id: string | null | undefined): void {
  if (id == null) return;
  _resolvedUserId = id;
}

function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (typeof window !== "undefined") {
    const token = localStorage.getItem("token");
    if (token) headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

let ltBaseUrl: string | null = null;
async function getLtBaseUrl(): Promise<string> {
  if (ltBaseUrl) return ltBaseUrl;
  try {
    const res = await fetch("/api/lower-third/config", { credentials: "include", headers: getAuthHeaders() });
    if (res.ok) {
      const data = await res.json();
      ltBaseUrl = data.ltBaseUrl || "http://localhost:3400";
    }
  } catch {}
  return ltBaseUrl || "http://localhost:3400";
}

const persisted = loadPersistedState();

export const useMainPresentationStore = create<MainPresentationState>((set, get) => {
  if (broadcastChannel) {
    broadcastChannel.onmessage = (event) => {
      const { type, payload } = event.data;
      if (type === "MAIN_PRESENTATION_UPDATE") {
        set({
          activeData: payload.activeData,
          isVisible: payload.isVisible,
          settings: payload.settings,
          enabled: payload.enabled,
        });
      }
    };
  }

  function pushToServer(
    overrides?: Partial<{
      enabled: boolean;
      isVisible: boolean;
      settings: MainPresentationSettings;
      activeData: MainPresentationBindingData | null;
    }>,
    directUserId?: string | null,
  ): Promise<PushResult> {
    const state = get();
    const userId = directUserId ?? state.userId ?? _resolvedUserId;
    if (!userId) return Promise.resolve(NO_USER_FAILURE);

    const body: Record<string, unknown> = {
      userId: String(userId),
      feature: "mainPresentation",
      settings: overrides?.settings ?? state.settings,
      isVisible: overrides?.isVisible ?? state.isVisible,
      enabled: overrides?.enabled ?? state.enabled,
    };
    if (overrides && "activeData" in overrides) {
      body.bindingData = overrides.activeData;
    } else {
      body.bindingData = state.activeData;
    }

    // Used to be `.catch(() => {})` with the response never read, so a plan
    // lock or a service that is down looked exactly like a push that worked.
    return postLtPush(body, getAuthHeaders());
  }

  return {
    enabled: persisted.enabled ?? true,
    userId: persisted.userId ?? null,
    // Merged (not just || DEFAULT_SETTINGS) so a settings object saved before
    // a new field was added (e.g. the reference fields above) still gets a
    // sensible default for it instead of undefined.
    settings: { ...DEFAULT_SETTINGS, ...(persisted.settings || {}) },
    activeData: null,
    isVisible: false,
    renderPageEnabled: persisted.renderPageEnabled ?? true,

    setUserId: (id) => {
      _resolvedUserId = id;
      set({ userId: id });
      persistState({ ...get(), userId: id });
    },

    setEnabled: (enabled) => {
      set({ enabled });
      persistState({ ...get(), enabled });
      pushToServer({ enabled });
      get().broadcastState();
    },

    setSettings: (partialSettings) => {
      const updated = { ...get().settings, ...partialSettings };
      set({ settings: updated });
      persistState({ ...get(), settings: updated });
      pushToServer({ settings: updated });
      get().broadcastState();
    },

    setActiveData: (data) => {
      set({ activeData: data, isVisible: !!data });
      get().broadcastState();
      pushToServer({ activeData: data, isVisible: !!data });
    },

    setIsVisible: (visible) => {
      set({ isVisible: visible });
      get().broadcastState();
      pushToServer({ isVisible: visible });
    },

    setRenderPageEnabled: (enabled) => {
      set({ renderPageEnabled: enabled });
      persistState({ ...get(), renderPageEnabled: enabled });
    },

    projectScripture: (verse, reference, version, forUserId) => {
      const activeData: MainPresentationBindingData = { verse, reference, version, type: "scripture" };
      set({ activeData, isVisible: true });
      get().broadcastState();
      pushToServer({ activeData, isVisible: true }, forUserId);
    },

    projectLyric: (lyrics, sectionTitle, songTitle, forUserId) => {
      const activeData: MainPresentationBindingData = { verse: lyrics, reference: sectionTitle || songTitle || "", version: songTitle || "", type: "lyrics" };
      set({ activeData, isVisible: true });
      get().broadcastState();
      pushToServer({ activeData, isVisible: true }, forUserId);
    },

    projectAnnouncement: (text, category, subtitle, forUserId) => {
      const activeData: MainPresentationBindingData = { verse: text, reference: category, version: subtitle, type: "announcement" };
      set({ activeData, isVisible: true });
      get().broadcastState();
      pushToServer({ activeData, isVisible: true }, forUserId);
    },

    clearActiveData: (forUserId?) => {
      set({ activeData: null, isVisible: false });
      get().broadcastState();
      pushToServer({ activeData: null, isVisible: false }, forUserId);
    },

    previewSample: (forUserId?) => {
      const activeData: MainPresentationBindingData = {
        verse:
          "For God so loved the world that he gave his one and only Son, that whoever believes in him shall not perish but have eternal life.",
        reference: "John 3:16",
        version: "KJV",
        type: "scripture",
      };
      set({ activeData, isVisible: true });
      get().broadcastState();
      return pushToServer({ activeData, isVisible: true }, forUserId);
    },

    broadcastState: () => {
      const { activeData, isVisible, settings, enabled } = get();
      try {
        broadcastChannel?.postMessage({
          type: "MAIN_PRESENTATION_UPDATE",
          payload: { activeData, isVisible, settings, enabled },
        });
      } catch {}
    },

    getRenderUrl: () => {
      const { userId } = get();
      const base = ltBaseUrl || "http://localhost:3400";
      getLtBaseUrl().then((url) => { ltBaseUrl = url; });
      return userId ? `${base}/p/${userId}` : `${base}/p/me`;
    },
  };
});
