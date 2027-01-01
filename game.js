/* ============================================================================
   Bloomstead: Cozy Block Puzzle
   Pure HTML5 Canvas + CSS + Vanilla JavaScript
   Uses ONLY the user's uploaded assets with imageSmoothingEnabled = false.
   ============================================================================ */

(() => {
  'use strict';

  const STAGE_W = 540;
  const STAGE_H = 960;
  const GRID_N = 8;
  const SAVE_KEY = 'bloomstead_save_v1';
  const UPGRADE_AD_COOLDOWN_MS = 5 * 60 * 1000; // Upgrade rewarded ad allowed at most once every 5 minutes

  // --------------------------------------------------------------------------
  // 0. PLAYGAMA BRIDGE v2 WRAPPER (safe fallback if offline/mock)
  // --------------------------------------------------------------------------
  const PG = {
    bridge: null,
    ready: false,
    language: 'en',
    gameReadySent: false,
    levelActive: false,
    levelPausedState: false,
    platformPaused: false,
    platformMuted: false,
    adInProgress: false,
    boardFullCount: 0,
    lastUpgradeAdAt: 0,
    serverTimeOffsetMs: 0,
    _interstitialDone: null,
    _rewardedDone: null,
    _rewardedGranted: false,

    async init() {
      try {
        if (!window.bridge || typeof window.bridge.initialize !== 'function') {
          console.warn('[Bridge] SDK not present, running offline fallback.');
          return;
        }
        await window.bridge.initialize();
        this.bridge = window.bridge;
        this.ready = true;

        // Read language once after initialization (English fallback)
        const lang = this.bridge.platform?.language;
        this.language = (typeof lang === 'string' && lang.length) ? lang : 'en';

        // Apply initial platform audio state
        if (typeof this.bridge.platform?.isAudioEnabled === 'boolean') {
          this.platformMuted = !this.bridge.platform.isAudioEnabled;
        }

        const EV = this.bridge.EVENT_NAME || {};

        // Listen to platform audio & pause signals
        if (this.bridge.platform && typeof this.bridge.platform.on === 'function') {
          if (EV.AUDIO_STATE_CHANGED) {
            this.bridge.platform.on(EV.AUDIO_STATE_CHANGED, isEnabled => {
              console.log('[PLATFORM] AUDIO_STATE_CHANGED:', isEnabled);
              this.platformMuted = !isEnabled;
              this.applyAudioState();
            });
          }
          if (EV.PAUSE_STATE_CHANGED) {
            this.bridge.platform.on(EV.PAUSE_STATE_CHANGED, isPaused => {
              console.log('[PLATFORM] PAUSE_STATE_CHANGED:', isPaused);
              this.platformPaused = Boolean(isPaused);
              if (this.platformPaused) {
                this.muteAudioNow();
              } else {
                this.applyAudioState();
              }
            });
          }
        }

        // Listen to advertisement state changes
        if (this.bridge.advertisement) {
          // Use Playgama Bridge config default (minimumDelayBetweenInterstitial: 60) with no conflicting runtime override
          // Per Bridge v2 docs: check interstitialState at startup in case platform opens an ad immediately
          if (this.bridge.advertisement.interstitialState === 'opened') {
            this.adInProgress = true;
            this.platformPaused = true;
            this.muteAudioNow();
          }
          console.log('[INTERSTITIAL] Interstitial supported:', Boolean(this.bridge.advertisement.isInterstitialSupported), '| state:', this.bridge.advertisement.interstitialState, '| minDelay:', this.bridge.advertisement.minimumDelayBetweenInterstitial);
        } else {
          console.log('[INTERSTITIAL] Interstitial unavailable: bridge.advertisement missing');
        }
        if (this.bridge.advertisement && typeof this.bridge.advertisement.on === 'function') {
          if (EV.INTERSTITIAL_STATE_CHANGED) {
            this.bridge.advertisement.on(EV.INTERSTITIAL_STATE_CHANGED, adState => {
              console.log('[Bridge] interstitial state:', adState);
              if (adState === 'loading') {
                console.log('[ADS] Interstitial loading');
                this.adInProgress = true;
                this.platformPaused = true;
                this.muteAudioNow();
              } else if (adState === 'opened') {
                console.log('[INTERSTITIAL] Opened');
                this.adInProgress = true;
                this.platformPaused = true;
                this.muteAudioNow();
              } else if (adState === 'closed') {
                console.log('[INTERSTITIAL] Closed');
                this.adInProgress = false;
                this.platformPaused = false;
                this.applyAudioState();
                const cb = this._interstitialDone;
                this._interstitialDone = null;
                if (cb) cb('closed');
              } else if (adState === 'failed') {
                console.log('[INTERSTITIAL] Interstitial failed');
                this.adInProgress = false;
                this.platformPaused = false;
                this.applyAudioState();
                const cb = this._interstitialDone;
                this._interstitialDone = null;
                if (cb) cb('failed');
              }
            });
          }
          if (EV.REWARDED_STATE_CHANGED) {
            this.bridge.advertisement.on(EV.REWARDED_STATE_CHANGED, adState => {
              console.log('[Bridge] rewarded state:', adState);
              if (adState === 'opened' || adState === 'loading') {
                this.adInProgress = true;
                this.platformPaused = true;
                this.muteAudioNow();
              } else if (adState === 'rewarded') {
                // ONLY grant reward when SDK explicitly reports 'rewarded'
                this._rewardedGranted = true;
              } else if (adState === 'closed' || adState === 'failed') {
                const granted = this._rewardedGranted && adState !== 'failed';
                this._rewardedGranted = false;
                this.adInProgress = false;
                this.platformPaused = false;
                this.applyAudioState();
                const cb = this._rewardedDone;
                this._rewardedDone = null;
                if (cb) cb(granted);
              }
            });
          }
        }

        this.applyAudioState();
        // Sync platform server time offset (best-effort; falls back cleanly to device clock)
        try {
          if (this.bridge.platform && typeof this.bridge.platform.getServerTime === 'function') {
            const st = await this.bridge.platform.getServerTime();
            if (typeof st === 'number' && Number.isFinite(st) && st > 0) {
              this.serverTimeOffsetMs = st - Date.now();
              console.log('[Bridge] server time synced, offset ms:', this.serverTimeOffsetMs);
            }
          }
        } catch (err) {
          console.warn('[Bridge] getServerTime unavailable, using device clock:', err?.message || err);
        }
        console.log('[ADS] Bridge initialized | platform:', this.bridge.platform?.id, '| lang:', this.language, '| audioEnabled:', !this.platformMuted);
      } catch (err) {
        console.warn('[Bridge] initialize failed, running offline fallback:', err?.message || err);
        this.bridge = null;
        this.ready = false;
      }
    },

    muteAudioNow() {
      if (typeof AudioFX !== 'undefined') {
        AudioFX.stopMusic();
        if (AudioFX.ctx) {
          const now = AudioFX.ctx.currentTime;
          if (AudioFX.musicGain) AudioFX.musicGain.gain.setValueAtTime(0, now);
          if (AudioFX.sfxGain) AudioFX.sfxGain.gain.setValueAtTime(0, now);
        }
      }
    },

    applyAudioState() {
      if (typeof AudioFX === 'undefined') return;
      if (this.platformMuted || this.platformPaused || this.adInProgress) {
        this.muteAudioNow();
        return;
      }
      if (AudioFX.ctx) {
        const now = AudioFX.ctx.currentTime;
        if (AudioFX.sfxGain) AudioFX.sfxGain.gain.setValueAtTime(state.muted ? 0 : 1, now);
        if (AudioFX.musicGain) AudioFX.musicGain.gain.setValueAtTime(state.musicMuted ? 0 : 1, now);
      }
      if (!state.musicMuted && state.hasInteracted && !document.hidden) {
        AudioFX.startMusic();
      }
    },

    sendMessage(message, params) {
      try {
        if (this.ready && this.bridge?.platform?.sendMessage) {
          if (params !== undefined) this.bridge.platform.sendMessage(message, params);
          else this.bridge.platform.sendMessage(message);
        }
      } catch (err) {
        console.warn('[Bridge] sendMessage failed:', message, err?.message || err);
      }
    },

    sendGameReadyOnce() {
      if (this.gameReadySent) return;
      this.gameReadySent = true;
      this.sendMessage('game_ready');
      console.log('[Bridge] sent game_ready');
    },

    loadingStart() {
      this.sendMessage('in_game_loading_started');
    },

    loadingStop() {
      this.sendMessage('in_game_loading_stopped');
    },

    levelStarted(level) {
      if (this.levelActive) return;
      this.levelActive = true;
      this.levelPausedState = false;
      this.sendMessage('level_started', { level: String(level) });
    },

    levelCompleted(level) {
      this.levelActive = false;
      this.levelPausedState = false;
      this.sendMessage('level_completed', { level: String(level) });
    },

    levelFailed(level) {
      this.levelActive = false;
      this.levelPausedState = false;
      this.sendMessage('level_failed', { level: String(level) });
    },

    syncGameplayState() {
      const shouldPlay = state.screen === 'game' && !state.modal && !this.platformPaused && !this.adInProgress;
      if (shouldPlay) {
        if (!this.levelActive) {
          this.levelStarted(state.level);
        } else if (this.levelPausedState) {
          this.levelPausedState = false;
          this.sendMessage('level_resumed', { level: String(state.level) });
        }
      } else if (this.levelActive && !this.levelPausedState) {
        this.levelPausedState = true;
        this.sendMessage('level_paused', { level: String(state.level) });
      }
    },

    async storageGet(key) {
      try {
        if (this.ready && this.bridge?.storage?.get) {
          const data = await this.bridge.storage.get([key]);
          if (Array.isArray(data) && data.length > 0 && data[0] != null) return data[0];
          if (typeof data === 'string') return data;
        }
      } catch (err) {
        console.warn('[Bridge] storage.get failed:', err?.message || err);
      }
      return null;
    },

    storageSet(key, val) {
      try {
        if (this.ready && this.bridge?.storage?.set) {
          this.bridge.storage.set([key], [val]).catch(() => {});
        }
      } catch (err) {
        console.warn('[Bridge] storage.set failed:', err?.message || err);
      }
    },

    storageDelete(key) {
      try {
        if (this.ready && this.bridge?.storage?.delete) {
          this.bridge.storage.delete([key]).catch(() => {});
        }
      } catch (err) {
        console.warn('[Bridge] storage.delete failed:', err?.message || err);
      }
    },

    isInterstitialSupported() {
      return Boolean(this.ready && this.bridge?.advertisement?.isInterstitialSupported);
    },

    isRewardedSupported() {
      return Boolean(this.ready && this.bridge?.advertisement?.isRewardedSupported);
    },

    showInterstitial(placement, onDone) {
      if (!this.isInterstitialSupported()) {
        console.log('[INTERSTITIAL] Unavailable (isInterstitialSupported=false)');
        if (onDone) onDone('unavailable');
        return;
      }
      if (this.adInProgress) {
        console.log('[INTERSTITIAL] Unavailable (ad already in progress)');
        if (onDone) onDone('busy');
        return;
      }
      let finished = false;
      let safetyTimer = null;
      const doneOnce = (outcome) => {
        if (finished) return;
        finished = true;
        if (safetyTimer) { clearTimeout(safetyTimer); safetyTimer = null; }
        this._interstitialDone = null;
        if (onDone) onDone(outcome || 'done');
      };
      this._interstitialDone = doneOnce;
      // Safety net if a platform adapter silently suppresses the ad without emitting closed/failed
      safetyTimer = setTimeout(() => {
        if (!finished && this.bridge?.advertisement?.interstitialState !== 'opened') {
          console.log('[INTERSTITIAL] Unavailable (no terminal event received)');
          this.adInProgress = false;
          this.platformPaused = false;
          this.applyAudioState();
          doneOnce('timeout');
        }
      }, 4000);
      try {
        const adv = this.bridge.advertisement;
        console.log('[INTERSTITIAL] BEFORE showInterstitial | placement:', placement, '| supported:', Boolean(adv?.isInterstitialSupported), '| stateBefore:', adv?.interstitialState, '| minDelay:', adv?.minimumDelayBetweenInterstitial);
        console.log('[INTERSTITIAL] Request started | placement:', placement);
        adv.showInterstitial(placement);
        console.log('[INTERSTITIAL] AFTER showInterstitial | stateAfter:', adv?.interstitialState);
      } catch (err) {
        console.log('[INTERSTITIAL] Error:', err?.message || err);
        this.adInProgress = false;
        this.platformPaused = false;
        this.applyAudioState();
        doneOnce('error');
      }
    },

    showRewarded(placement, onRewarded, onNotRewarded) {
      if (!this.isRewardedSupported() || this.adInProgress) {
        if (onNotRewarded) onNotRewarded();
        return;
      }
      this._rewardedGranted = false;
      this._rewardedDone = granted => {
        if (granted) {
          if (onRewarded) onRewarded();
        } else {
          if (onNotRewarded) onNotRewarded();
        }
      };
      try {
        this.bridge.advertisement.showRewarded(placement);
      } catch (err) {
        console.warn('[Bridge] showRewarded failed:', err?.message || err);
        this._rewardedDone = null;
        this._rewardedGranted = false;
        this.adInProgress = false;
        this.platformPaused = false;
        this.applyAudioState();
        if (onNotRewarded) onNotRewarded();
      }
    },
  };

  // Centralized RewardedAdManager built strictly on the existing Playgama Bridge v2 wrapper
  const RewardedAdManager = {
    _seq: 0,
    isSupported() {
      return PG.isRewardedSupported();
    },
    isBusy() {
      return Boolean(PG.adInProgress);
    },
    hasClaimedTx(txId) {
      return Boolean(txId && Array.isArray(state.rewardedTxLog) && state.rewardedTxLog.includes(txId));
    },
    markClaimedTx(txId) {
      if (!txId) return;
      if (!Array.isArray(state.rewardedTxLog)) state.rewardedTxLog = [];
      if (!state.rewardedTxLog.includes(txId)) {
        state.rewardedTxLog.push(txId);
        if (state.rewardedTxLog.length > 60) state.rewardedTxLog = state.rewardedTxLog.slice(-60);
      }
    },
    makeTxId(prefix) {
      this._seq += 1;
      return `${prefix}-${Date.now()}-${this._seq}`;
    },
    request(placement, txId, { onRewarded, onFailedOrCancelled, onUnavailable } = {}) {
      if (!this.isSupported()) {
        showToast('No ad available right now.');
        if (onUnavailable) onUnavailable();
        else if (onFailedOrCancelled) onFailedOrCancelled('unavailable');
        return false;
      }
      if (this.isBusy()) {
        return false;
      }
      if (txId && this.hasClaimedTx(txId)) {
        showToast('Reward already claimed!');
        if (onFailedOrCancelled) onFailedOrCancelled('duplicate');
        return false;
      }
      let settled = false;
      PG.showRewarded(
        placement,
        () => {
          if (settled) return;
          settled = true;
          if (txId && this.hasClaimedTx(txId)) return;
          if (txId) this.markClaimedTx(txId);
          if (onRewarded) onRewarded(txId);
        },
        () => {
          if (settled) return;
          settled = true;
          showToast('Ad closed or unavailable — no reward granted.');
          if (onFailedOrCancelled) onFailedOrCancelled('failed_or_cancelled');
        }
      );
      return true;
    },
  };

  // Unified PlaygamaAdManager (interstitial + rewarded) built strictly on Playgama Bridge v2
  const PlaygamaAdManager = {
    isInterstitialSupported() {
      return PG.isInterstitialSupported();
    },
    isRewardedSupported() {
      return PG.isRewardedSupported();
    },
    isBusy() {
      return Boolean(PG.adInProgress);
    },
    showInterstitial(placement, onDone) {
      PG.showInterstitial(placement, onDone);
    },
    requestRewarded(placement, txId, handlers) {
      return RewardedAdManager.request(placement, txId, handlers);
    },
  };

  // --------------------------------------------------------------------------
  // 1. EXACT VERIFIED SPRITE ATLAS DEFINITIONS (tight alpha bounding boxes)
  // --------------------------------------------------------------------------
  const ASSET_FILES = {
    bg: 'assets/background.jpg',
    logo: 'assets/logo.png',
    tiles: 'assets/tiles_icons.png',
    ui: 'assets/ui.png',
    chars: 'assets/characters.png',
    buildings: 'assets/buildings.png',
    nature: 'assets/nature.png',
    ground: 'assets/ground_tileset.jpg',
  };

  const SPRITES = {
    // logo.png (1024x512)
    logo: ['logo', 6, 19, 1018, 488],

    // tiles_icons.png (1024x682)
    tile_flower: ['tiles', 416, 46, 192, 185],
    tile_wood: ['tiles', 672, 47, 192, 184],
    tile_meal: ['tiles', 163, 274, 191, 180],
    icon_coin: ['tiles', 429, 279, 173, 172],
    icon_wood: ['tiles', 669, 282, 197, 161],
    icon_flower: ['tiles', 167, 488, 187, 173],
    icon_gift: ['tiles', 667, 476, 199, 188],

    // ui.png (1024x682)
    board_frame: ['ui', 28, 8, 375, 357],
    btn_yellow: ['ui', 434, 120, 258, 86],
    btn_green: ['ui', 711, 120, 279, 86],
    btn_settings: ['ui', 889, 239, 101, 101],
    btn_close: ['ui', 887, 348, 100, 99],
    quest_banner: ['ui', 24, 392, 400, 124],
    tray_panel: ['ui', 449, 459, 382, 125],
    btn_play_icon: ['ui', 854, 484, 127, 88],
    bar_empty: ['ui', 45, 544, 356, 37],
    btn_retry_icon: ['ui', 710, 591, 120, 84],
    btn_calendar: ['ui', 854, 585, 127, 90],
    bar_fill: ['ui', 50, 612, 217, 28],

    // characters.png (1024x682)
    fox_happy: ['chars', 134, 8, 195, 206],
    fox_idle: ['chars', 414, 12, 171, 201],
    fox_sad: ['chars', 694, 28, 174, 183],
    bunny_happy: ['chars', 167, 225, 164, 219],
    bunny_idle: ['chars', 441, 228, 129, 214],
    bunny_sad: ['chars', 707, 236, 158, 208],
    bear_happy: ['chars', 155, 458, 190, 215],
    bear_idle: ['chars', 427, 460, 158, 213],
    bear_sad: ['chars', 701, 462, 149, 208],

    // buildings.png (1024x512)
    b_cottage: ['buildings', 17, 8, 339, 276],
    b_windmill: ['buildings', 385, 15, 259, 265],
    b_barn: ['buildings', 670, 63, 339, 217],
    b_market: ['buildings', 138, 303, 330, 201],
    b_bridge: ['buildings', 504, 342, 399, 158],

    // nature.png (1024x682)
    tree_autumn: ['nature', 28, 9, 286, 287],
    tree_green: ['nature', 330, 9, 253, 281],
    bush_pink: ['nature', 583, 120, 186, 166],
    bush_mixed: ['nature', 796, 153, 204, 137],
    pond: ['nature', 29, 341, 382, 186],
    lantern: ['nature', 437, 310, 163, 219],
    fence: ['nature', 636, 377, 357, 137],
    leaf_red: ['nature', 76, 561, 89, 92],
    leaf_maple: ['nature', 209, 563, 111, 99],
    leaf_yellow: ['nature', 358, 572, 83, 85],
    leaf_orange: ['nature', 486, 588, 72, 58],
    sparkle_a: ['nature', 636, 560, 123, 97],
    sparkle_b: ['nature', 816, 569, 103, 82],

    // ground_tileset.jpg (1024x682 — clean borderless interior tile crops!)
    g_grass:       ['ground', 26,  20, 96, 86],
    g_lush:        ['ground', 151, 20, 96, 86],
    g_flower_w:    ['ground', 275, 20, 96, 86],
    g_flower_p:    ['ground', 401, 20, 96, 86],
    g_flower_y:    ['ground', 528, 20, 96, 86],
    g_flower_mix:  ['ground', 653, 20, 96, 86],
    g_path:        ['ground', 786, 20, 86, 86],
    g_path_pebble: ['ground', 905, 20, 86, 86],
    g_water:       ['ground', 26,  250, 96, 76],
    g_water_lily:  ['ground', 151, 250, 96, 76],
  };

  // 40x40 Buildable Village World constants
  const WORLD_N = 40;
  const TILE_PX = 48;
  const WORLD_PX = WORLD_N * TILE_PX; // 1920 x 1920

  // Tile footprints (width x height in grid tiles)
  const ITEM_FOOTPRINTS = {
    cottage:     { w: 3, h: 2 },
    windmill:    { w: 2, h: 2 },
    barn:        { w: 3, h: 2 },
    market:      { w: 2, h: 2 },
    bridge:      { w: 3, h: 1 },
    tree_autumn: { w: 1, h: 1 },
    tree_green:  { w: 1, h: 1 },
    bush_mixed:  { w: 1, h: 1 },
    lantern:     { w: 1, h: 1 },
    fence:       { w: 1, h: 1 },
  };

  // Expandable outer land plots around the starter 16x16 center (12..27, 12..27)
  const LAND_PLOTS = {
    center: { x0: 12, y0: 12, x1: 27, y1: 27, label: 'Center', coins: 0,   wood: 0 },
    north:  { x0: 12, y0: 0,  x1: 27, y1: 11, label: 'North Meadow', coins: 120, wood: 10 },
    south:  { x0: 12, y0: 28, x1: 27, y1: 39, label: 'South Grove',  coins: 140, wood: 12 },
    west:   { x0: 0,  y0: 0,  x1: 11, y1: 39, label: 'West Woods',   coins: 180, wood: 16 },
    east:   { x0: 28, y0: 0,  x1: 39, y1: 39, label: 'East Brook',   coins: 180, wood: 16 },
  };

  // Exact inner 8x8 dark grid relative to ui.png board_frame (28, 8, 375, 357)
  const BOARD_INNER_REL = { rx: 47, ry: 43, rw: 282, rh: 283 };
  // Exact 3 cream slots relative to ui.png tray_panel (449, 459, 382, 125)
  const TRAY_SLOTS_REL = [
    { rx: 31, ry: 22, rw: 95, rh: 78 },
    { rx: 144, ry: 22, rw: 95, rh: 78 },
    { rx: 258, ry: 22, rw: 94, rh: 78 },
  ];

  // Tile types placed on the 8x8 grid (each maps directly to an asset sprite!)
  const TILE_META = {
    flower: { sprite: 'tile_flower', icon: 'icon_flower', label: 'Flower',  res: 'flowers', coins: 6 },
    wood:   { sprite: 'tile_wood',   icon: 'icon_wood',   label: 'Wood',    res: 'wood',    coins: 5 },
    meal:   { sprite: 'tile_meal',   icon: 'tile_meal',   label: 'Chicken', res: 'apples',  coins: 8 },
  };

  // Villagers
  const VILLAGERS = {
    fox:   { name: 'Fox',   idle: 'fox_idle',   happy: 'fox_happy',   sad: 'fox_sad' },
    bunny: { name: 'Bunny', idle: 'bunny_idle', happy: 'bunny_happy', sad: 'bunny_sad' },
    bear:  { name: 'Bear',  idle: 'bear_idle',  happy: 'bear_happy',  sad: 'bear_sad' },
  };

  // Shop catalog — Buildings & Cozy Decor (appear live in Village when bought!)
  const SHOP_ITEMS = [
    {
      id: 'cottage', name: 'Cozy Cottage', category: 'building', sprite: 'b_cottage',
      cost: 80, desc: 'Unlocks Chicken requests for villagers.',
      village: { x: 130, y: 475, w: 175 },
      upgrades: [
        { coins: 100, wood: 10, flowers: 10, perk: 'Chicken quests +15 bonus coins' },
        { coins: 180, wood: 18, flowers: 18, perk: 'Chicken quests +35 bonus coins' },
      ],
    },
    {
      id: 'windmill', name: 'Meadow Windmill', category: 'building', sprite: 'b_windmill',
      cost: 150, desc: 'Tap to collect 20 coins every 4 hours.',
      village: { x: 420, y: 410, w: 138 },
      upgrades: [
        { coins: 140, wood: 14, flowers: 10, perk: '35 coins every 4 hours' },
        { coins: 240, wood: 22, flowers: 18, perk: '55 coins every 4 hours' },
      ],
    },
    {
      id: 'barn', name: 'Red Barn', category: 'building', sprite: 'b_barn',
      cost: 220, desc: 'Adds a Hold Block slot in the puzzle.',
      village: { x: 350, y: 545, w: 165 },
      upgrades: [
        { coins: 160, wood: 18, flowers: 12, perk: 'Held block gives +2 bonus coins' },
        { coins: 260, wood: 26, flowers: 20, perk: 'Held block gives +5 bonus coins' },
      ],
    },
    {
      id: 'market', name: 'Market Stall', category: 'building', sprite: 'b_market',
      cost: 300, desc: 'Trade 10 wood or 10 flowers for 30 coins.',
      village: { x: 155, y: 635, w: 162 },
      upgrades: [
        { coins: 180, wood: 15, flowers: 15, perk: 'Trade gives 42 coins' },
        { coins: 280, wood: 24, flowers: 24, perk: 'Trade gives 56 coins' },
      ],
    },
    {
      id: 'bridge', name: 'Brook Bridge', category: 'building', sprite: 'b_bridge',
      cost: 380, desc: 'Unlocks Sunny Brook (Area 2) after 10 levels.',
      village: { x: 375, y: 685, w: 190 },
      upgrades: [
        { coins: 200, wood: 20, flowers: 15, perk: 'Area 2: Level bonus: +10 coins' },
        { coins: 320, wood: 30, flowers: 25, perk: 'Area 2: Level bonus: +20 coins' },
      ],
    },
    {
      id: 'tree_autumn', name: 'Autumn Tree', category: 'decor', sprite: 'tree_autumn',
      cost: 60, desc: 'Collect 5 wood every 4 hours.',
      collect: { res: 'wood', amount: 5, icon: 'icon_wood', label: 'wood' },
      village: { x: 75, y: 400, w: 112 },
    },
    {
      id: 'tree_green', name: 'Green Oak', category: 'decor', sprite: 'tree_green',
      cost: 60, desc: 'Collect 5 wood every 4 hours.',
      collect: { res: 'wood', amount: 5, icon: 'icon_wood', label: 'wood' },
      village: { x: 472, y: 485, w: 108 },
    },
    {
      id: 'bush_mixed', name: 'Flower Bush', category: 'decor', sprite: 'bush_mixed',
      cost: 45, desc: 'Collect 5 flowers every 4 hours.',
      collect: { res: 'flowers', amount: 5, icon: 'icon_flower', label: 'flowers' },
      village: { x: 255, y: 585, w: 86 },
    },
    {
      id: 'lantern', name: 'Path Lantern', category: 'decor', sprite: 'lantern',
      cost: 55, desc: 'Level bonus: +5 coins on level complete.',
      village: { x: 270, y: 715, w: 66 },
    },
    {
      id: 'fence', name: 'Timber Fence', category: 'decor', sprite: 'fence',
      cost: 40, desc: 'Level bonus: +5 coins on level complete.',
      village: { x: 102, y: 735, w: 120 },
    },
  ];

  // Starter Meadow Pond (also tappable to collect 5 flowers every 4 hours!)
  const POND_ITEM = {
    id: 'pond', name: 'Meadow Pond', category: 'nature', sprite: 'pond',
    desc: 'Collect 5 flowers every 4 hours.',
    collect: { res: 'flowers', amount: 5, icon: 'icon_flower', label: 'flowers' },
    village: { x: 378, y: 705, w: 195 },
  };

  const WINDMILL_COOLDOWN_MS = 4 * 60 * 60 * 1000; // 4 hours
  const DECOR_BONUS_EACH = 5;

  // Block shapes (cozy mix of small, medium and classic puzzle pieces)
  const SHAPES = [
    [[0, 0]],                                       // 1x1
    [[0, 0], [1, 0]],                               // 1x2 H
    [[0, 0], [0, 1]],                               // 1x2 V
    [[0, 0], [1, 0], [2, 0]],                       // 1x3 H
    [[0, 0], [0, 1], [0, 2]],                       // 1x3 V
    [[0, 0], [1, 0], [0, 1], [1, 1]],               // 2x2 square
    [[0, 0], [0, 1], [1, 1]],                       // L3 A
    [[1, 0], [0, 1], [1, 1]],                       // L3 B
    [[0, 0], [1, 0], [0, 1]],                       // L3 C
    [[0, 0], [1, 0], [1, 1]],                       // L3 D
    [[0, 0], [1, 0], [2, 0], [0, 1]],               // L4
    [[0, 0], [1, 0], [2, 0], [2, 1]],               // J4
    [[0, 0], [1, 0], [2, 0], [1, 1]],               // T4
    [[0, 0], [1, 0], [1, 1], [2, 1]],               // S4
    [[1, 0], [2, 0], [0, 1], [1, 1]],               // Z4
    [[0, 0], [1, 0], [2, 0], [3, 0]],               // 1x4 H
    [[0, 0], [0, 1], [0, 2], [0, 3]],               // 1x4 V
  ];

  // --------------------------------------------------------------------------
  // 2. SEEDED PRNG (used for Daily Puzzle using YYYY-MM-DD date seed)
  // --------------------------------------------------------------------------
  function getPlatformNow() {
    return new Date(Date.now() + (typeof PG !== 'undefined' ? (PG.serverTimeOffsetMs || 0) : 0));
  }

  function getTodayKey() {
    const d = getPlatformNow();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  const DAILY_GIFT_REWARDS = [
    { day: 1, coins: 100, wood: 0,  flowers: 0,  sprite: 'icon_coin', label: '100 Coins' },
    { day: 2, coins: 150, wood: 0,  flowers: 0,  sprite: 'icon_coin', label: '150 Coins' },
    { day: 3, coins: 200, wood: 0,  flowers: 0,  sprite: 'icon_coin', label: '200 Coins' },
    { day: 4, coins: 250, wood: 0,  flowers: 0,  sprite: 'icon_coin', label: '250 Coins' },
    { day: 5, coins: 350, wood: 0,  flowers: 0,  sprite: 'icon_coin', label: '350 Coins' },
    { day: 6, coins: 450, wood: 0,  flowers: 0,  sprite: 'icon_coin', label: '450 Coins' },
    { day: 7, coins: 700, wood: 10, flowers: 10, sprite: 'icon_gift', label: '700 Coins + Special Gift' },
  ];

  function normalizeDailyGift(raw) {
    const g = raw && typeof raw === 'object' ? raw : {};
    const dayNum = Number(g.day);
    return {
      lastClaimDate: typeof g.lastClaimDate === 'string' ? g.lastClaimDate : '',
      day: dayNum >= 1 && dayNum <= 7 ? Math.floor(dayNum) : 1,
      totalClaimed: Number.isFinite(Number(g.totalClaimed)) && Number(g.totalClaimed) >= 0 ? Math.floor(Number(g.totalClaimed)) : 0,
      history: Array.isArray(g.history) ? g.history.slice(-14) : [],
    };
  }

  function canClaimDailyGift(todayKey = getTodayKey()) {
    const g = state.dailyGift || { lastClaimDate: '' };
    if (!g.lastClaimDate) return true;
    // Strict chronological YYYY-MM-DD check blocks same-day claims AND moving device date backwards
    return todayKey > g.lastClaimDate;
  }

  function getMsUntilMidnight() {
    const now = getPlatformNow();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
    return Math.max(0, next.getTime() - now.getTime());
  }

  function formatCountdown(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const h = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function hashString(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // --------------------------------------------------------------------------
  // 3. WEB AUDIO SYNTHESIZER (gentle cozy SFX, mutable)
  // --------------------------------------------------------------------------
  const AudioFX = {
    ctx: null,
    musicGain: null,
    sfxGain: null,
    activeMusicOscs: new Set(),
    bgmTimer: null,
    bgmStep: 0,
    unlock() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        // Two strictly separate gain buses routed to the single AudioContext destination
        this.musicGain = this.ctx.createGain();
        this.musicGain.gain.value = (state.musicMuted || PG.platformMuted || PG.platformPaused) ? 0 : 1;
        this.musicGain.connect(this.ctx.destination);

        this.sfxGain = this.ctx.createGain();
        this.sfxGain.gain.value = (state.muted || PG.platformMuted || PG.platformPaused) ? 0 : 1;
        this.sfxGain.connect(this.ctx.destination);
      } else {
        const now = this.ctx.currentTime;
        if (this.musicGain) this.musicGain.gain.setValueAtTime((state.musicMuted || PG.platformMuted || PG.platformPaused) ? 0 : 1, now);
        if (this.sfxGain) this.sfxGain.gain.setValueAtTime((state.muted || PG.platformMuted || PG.platformPaused) ? 0 : 1, now);
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    },
    tone(freq, dur, type = 'triangle', gainVal = 0.12, slideTo = null, delay = 0) {
      if (state.muted || PG.platformMuted || PG.platformPaused) return;
      this.unlock();
      if (!this.ctx || !this.sfxGain) return;
      const now = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, now + dur);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(gainVal, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    },
    click()    { this.tone(520, 0.07, 'triangle', 0.09, 640); },
    lift()     { this.tone(360, 0.09, 'sine', 0.1, 510); },
    snap()     { this.tone(240, 0.09, 'triangle', 0.14, 140); this.tone(480, 0.05, 'sine', 0.06, 560, 0.02); },
    invalid()  { this.tone(190, 0.12, 'sawtooth', 0.05, 130); },
    coin()     { this.tone(880, 0.1, 'sine', 0.08, 1175); this.tone(1175, 0.14, 'sine', 0.07, 1397, 0.06); },
    greet()    { this.tone(660, 0.12, 'sine', 0.09, 784); this.tone(880, 0.14, 'sine', 0.07, 988, 0.07); },
    musicTone(freq, dur, type = 'sine', gainVal = 0.022) {
      if (state.musicMuted || PG.platformMuted || PG.platformPaused || document.hidden) return;
      this.unlock();
      if (!this.ctx || !this.musicGain || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(gainVal, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(this.musicGain);
      this.activeMusicOscs.add(osc);
      osc.onended = () => {
        this.activeMusicOscs.delete(osc);
        try { osc.disconnect(); gain.disconnect(); } catch {}
      };
      osc.start(now);
      osc.stop(now + dur + 0.03);
    },
    startMusic() {
      if (this.bgmTimer !== null || state.musicMuted || PG.platformMuted || PG.platformPaused || document.hidden) return;
      this.unlock();
      if (this.musicGain && this.ctx) {
        const now = this.ctx.currentTime;
        this.musicGain.gain.cancelScheduledValues(now);
        this.musicGain.gain.setValueAtTime(1, now);
      }
      // Gentle cozy pentatonic kalimba loop (calm, airy, low volume, strictly one loop)
      const melody = [523, 659, 587, 784, 659, 523, 440, 523, 587, 659, 523, 392, 440, 523, 587, 523];
      const bass   = [261, null, 293, null, 220, null, 196, null];
      this.bgmTimer = setInterval(() => {
        if (state.musicMuted || PG.platformMuted || PG.platformPaused || document.hidden) { this.stopMusic(); return; }
        if (!this.ctx || this.ctx.state !== 'running') return;
        const m = melody[this.bgmStep % melody.length];
        const b = bass[this.bgmStep % bass.length];
        if (m) this.musicTone(m, 0.55, 'sine', 0.022);
        if (b) this.musicTone(b, 0.9, 'triangle', 0.018);
        this.bgmStep++;
      }, 720);
    },
    stopMusic() {
      // Clear timer/interval immediately
      if (this.bgmTimer !== null) {
        clearInterval(this.bgmTimer);
        this.bgmTimer = null;
      }
      // Silence music gain node immediately (gain = 0)
      if (this.musicGain && this.ctx) {
        const now = this.ctx.currentTime;
        this.musicGain.gain.cancelScheduledValues(now);
        this.musicGain.gain.setValueAtTime(0, now);
      }
      // Stop and disconnect every active/scheduled music oscillator
      this.activeMusicOscs.forEach(osc => {
        try { osc.stop(); } catch {}
        try { osc.disconnect(); } catch {}
      });
      this.activeMusicOscs.clear();
      // Pause any <audio> element if present
      document.querySelectorAll('audio').forEach(el => {
        try { el.pause(); } catch {}
      });
    },
    clear(lines = 1) {
      const notes = [523, 659, 784, 1046, 1318];
      const count = Math.min(notes.length, 2 + lines);
      for (let i = 0; i < count; i++) {
        this.tone(notes[i], 0.22, 'triangle', 0.11, notes[i] * 1.03, i * 0.055);
      }
    },
    buy() {
      this.tone(587, 0.1, 'triangle', 0.11, 784);
      this.tone(784, 0.14, 'triangle', 0.11, 1046, 0.08);
      this.tone(1046, 0.22, 'sine', 0.09, 1318, 0.16);
    },
    levelWin() {
      [523, 659, 784, 1046, 987, 1046, 1318].forEach((f, i) => {
        this.tone(f, i === 6 ? 0.4 : 0.14, 'triangle', 0.12, null, i * 0.085);
      });
    },
    gameOver() {
      [392, 349, 311, 261].forEach((f, i) => {
        this.tone(f, 0.22, 'sine', 0.09, f * 0.96, i * 0.13);
      });
    },
  };

  // --------------------------------------------------------------------------
  // 4. STATE & LOCALSTORAGE PERSISTENCE
  // --------------------------------------------------------------------------
  function defaultSave() {
    return {
      coins: 120,
      wood: 8,
      flowers: 8,
      apples: 2,
      level: 1,
      score: 0,
      bestScore: 0,
      totalLines: 0,
      totalBlocks: 0,
      levelsCompleted: 0,
      dailyCompleted: {},
      dailyGift: { lastClaimDate: '', day: 1, totalClaimed: 0, history: [] },
      rewardedTxLog: [],
      owned: [],
      buildingLevels: {},
      windmillLastCollect: 0,
      itemTimers: {},
      heldBlock: null,
      villageArea: 1,
      villageCompleteSeen: false,
      winterOwned: [],
      weekly: { key: '', lines: 0, blocks: 0, levels: 0, claimed: {} },
      world: null,
      muted: false,
      musicMuted: false,
      board: null,
      tray: null,
      quest: null,
    };
  }

  function loadSave() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return defaultSave();
      const parsed = JSON.parse(raw);
      return {
        ...defaultSave(),
        ...parsed,
        buildingLevels: parsed.buildingLevels && typeof parsed.buildingLevels === 'object' ? parsed.buildingLevels : {},
        itemTimers: parsed.itemTimers && typeof parsed.itemTimers === 'object' ? parsed.itemTimers : {},
        dailyGift: normalizeDailyGift(parsed.dailyGift),
      };
    } catch {
      return defaultSave();
    }
  }

  function saveNow() {
    try {
      const payload = JSON.stringify({
        coins: state.coins,
        wood: state.wood,
        flowers: state.flowers,
        apples: state.apples,
        level: state.level,
        score: state.score,
        bestScore: state.bestScore,
        totalLines: state.totalLines,
        totalBlocks: state.totalBlocks,
        levelsCompleted: state.levelsCompleted,
        dailyCompleted: state.dailyCompleted,
        dailyGift: state.dailyGift,
        rewardedTxLog: Array.isArray(state.rewardedTxLog) ? state.rewardedTxLog.slice(-60) : [],
        owned: state.owned,
        buildingLevels: state.buildingLevels,
        windmillLastCollect: state.windmillLastCollect,
        itemTimers: state.itemTimers,
        heldBlock: state.mode === 'classic' ? state.heldBlock : state.classicBackup?.heldBlock || null,
        villageArea: state.villageArea,
        villageCompleteSeen: state.villageCompleteSeen,
        winterOwned: state.winterOwned,
        weekly: state.weekly,
        world: state.world,
        muted: state.muted,
        musicMuted: state.musicMuted,
        board: state.mode === 'classic' ? state.board : state.classicBackup?.board || null,
        tray: state.mode === 'classic' ? state.tray : state.classicBackup?.tray || null,
        quest: state.mode === 'classic' ? state.quest : state.classicBackup?.quest || null,
      });
      if (PG.ready) {
        PG.storageSet(SAVE_KEY, payload);
      } else {
        localStorage.setItem(SAVE_KEY, payload);
      }
    } catch {
      // Ignore storage quota errors gracefully
    }
  }

  const saved = loadSave();
  const state = {
    screen: 'home',       // 'home' | 'game' | 'village'
    modal: null,          // null | 'shop' | 'collection' | 'settings' | 'levelComplete' | 'boardFull' | 'building'
    activeBuildingId: null,
    mode: 'classic',      // 'classic' | 'daily'
    dailyKey: getTodayKey(),
    dailyRng: null,
    classicBackup: null,

    coins: saved.coins,
    wood: saved.wood,
    flowers: saved.flowers,
    apples: saved.apples,
    level: saved.level,
    score: saved.score,
    bestScore: saved.bestScore,
    totalLines: saved.totalLines,
    totalBlocks: saved.totalBlocks,
    levelsCompleted: saved.levelsCompleted,
    dailyCompleted: saved.dailyCompleted || {},
    dailyGift: normalizeDailyGift(saved.dailyGift),
    rewardedTxLog: Array.isArray(saved.rewardedTxLog) ? saved.rewardedTxLog.slice(-60) : [],
    owned: Array.isArray(saved.owned) ? saved.owned : [],
    buildingLevels: saved.buildingLevels || {},
    windmillLastCollect: saved.windmillLastCollect || 0,
    itemTimers: saved.itemTimers || {},
    heldBlock: saved.heldBlock || null,
    villageArea: saved.villageArea === 2 ? 2 : saved.villageArea === 3 ? 3 : 1,
    villageCompleteSeen: Boolean(saved.villageCompleteSeen),
    winterOwned: Array.isArray(saved.winterOwned) ? saved.winterOwned : [],
    weekly: saved.weekly && typeof saved.weekly === 'object' ? saved.weekly : { key: '', lines: 0, blocks: 0, levels: 0, claimed: {} },
    world: saved.world && typeof saved.world === 'object' ? saved.world : null,
    cam: { x: WORLD_PX / 2, y: WORLD_PX / 2, zoom: 1.24, drag: null, pinchDist: null, pointers: {} },
    editMode: false,
    editTool: 'move', // 'move' | 'fence' | 'gate' | 'path' | 'water' | 'erase'
    drawPreview: null, // { tx, ty, valid, tool }
    undoStack: [],
    currentStroke: null,
    placing: null,    // { id, isNew, cost, fromUid, tx, ty, w, h }
    selectedUid: null,
    snowflakes: [],
    muted: Boolean(saved.muted),
    musicMuted: Boolean(saved.musicMuted),
    hasInteracted: false,

    board: saved.board || createEmptyBoard(),
    tray: saved.tray || [null, null, null],
    quest: saved.quest || null,
    lastReward: { coins: 0, flowers: 0, wood: 0, apples: 0, decorBonus: 0, bridgeBonus: 0 },

    // Interaction & animation state
    drag: null,
    pressId: null,
    hitboxes: [],
    leaves: [],
    sparkles: [],
    smoke: [],
    butterflies: [],
    homeIdle: { nextAt: 2.8, actor: null, kind: null, timer: 0 },
    homeGreeting: { actor: null, text: '', timer: 0 },
    flyers: [],
    popups: [],
    villagerHop: { fox: 0, bunny: 0, bear: 0 },
    topBarPop: { coins: 0, wood: 0, flowers: 0 },
    questDisplayFrac: 0,
    popInAnims: {},
    actors: [
      { id: 'fox',   x: 150, y: 780, tx: 150, ty: 780, wp: [], dir: 1,  speed: 62, state: 'walk', timer: 0.4, indoorAt: null, enterProg: 0, bubble: null, carrying: null, targetItem: null, actionFx: 0, buddy: false },
      { id: 'bunny', x: 270, y: 660, tx: 270, ty: 660, wp: [], dir: -1, speed: 56, state: 'walk', timer: 0.8, indoorAt: null, enterProg: 0, bubble: null, carrying: null, targetItem: null, actionFx: 0, buddy: false },
      { id: 'bear',  x: 340, y: 790, tx: 340, ty: 790, wp: [], dir: 1,  speed: 48, state: 'walk', timer: 0.6, indoorAt: null, enterProg: 0, bubble: null, carrying: null, targetItem: null, actionFx: 0, buddy: false },
    ],
    ripples: [],
    indoorActive: {},
    villageSmoke: [],
    boardShake: 0,
    time: 0,
    confirmReset: false,
  };

  function getBuildingLevel(id) {
    if (!state.owned.includes(id)) return 0;
    const raw = Number(state.buildingLevels[id] || 1);
    return Math.max(1, Math.min(3, raw));
  }

  function getWindmillRemainingMs() {
    if (!state.owned.includes('windmill')) return WINDMILL_COOLDOWN_MS;
    const last = Math.max(state.itemTimers.windmill || 0, state.windmillLastCollect || 0);
    const elapsed = Date.now() - last;
    return Math.max(0, WINDMILL_COOLDOWN_MS - elapsed);
  }

  function getItemRemainingMs(id) {
    if (id === 'windmill') return getWindmillRemainingMs();
    if (id !== 'pond' && !state.owned.includes(id)) return WINDMILL_COOLDOWN_MS;
    const last = state.itemTimers[id] || 0;
    const elapsed = Date.now() - last;
    return Math.max(0, WINDMILL_COOLDOWN_MS - elapsed);
  }

  function formatDuration(ms) {
    const totalSec = Math.ceil(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  }

  function getMarketPayout() {
    const lvl = getBuildingLevel('market');
    return lvl === 3 ? 56 : lvl === 2 ? 42 : 30;
  }

  function getBarnHoldBonus() {
    const lvl = getBuildingLevel('barn');
    return lvl === 3 ? 5 : lvl === 2 ? 2 : 0;
  }

  function getDecorBonus() {
    // Lantern and Timber Fence (non-timer decor) grant +5 coins on level complete
    return SHOP_ITEMS.filter(i => i.category === 'decor' && !i.collect && state.owned.includes(i.id)).length * DECOR_BONUS_EACH;
  }

  function getBridgeBonus() {
    const lvl = getBuildingLevel('bridge');
    return lvl === 3 ? 20 : lvl === 2 ? 10 : 0;
  }

  const MAIN_BUILDING_IDS = ['cottage', 'windmill', 'barn', 'market', 'bridge'];
  const WINTER_ITEMS = [
    { id: 'w_pine',    name: 'Frosted Pine',   sprite: 'tree_green', cost: 120, desc: 'Winter decor for Snowy Meadow.', x: 95,  y: 445, w: 126 },
    { id: 'w_lantern', name: 'Winter Lantern', sprite: 'lantern',    cost: 140, desc: 'Warm glow across the snow.',     x: 132, y: 740, w: 72  },
    { id: 'w_fence',   name: 'Snowy Fence',    sprite: 'fence',      cost: 160, desc: 'Frames the frosty path.',        x: 416, y: 746, w: 146 },
    { id: 'w_cottage', name: 'Snowy Retreat',  sprite: 'b_cottage',  cost: 240, desc: 'Level bonus: +15 coins.',        x: 272, y: 560, w: 176 },
  ];

  function getWeekKey() {
    const d = new Date();
    const first = new Date(d.getFullYear(), 0, 1);
    const week = Math.ceil((((d - first) / 86400000) + first.getDay() + 1) / 7);
    return `${d.getFullYear()}-W${String(week).padStart(2, '0')}`;
  }

  function ensureWeekly() {
    const wk = getWeekKey();
    if (!state.weekly || state.weekly.key !== wk) {
      state.weekly = { key: wk, lines: 0, blocks: 0, levels: 0, claimed: {} };
    }
    if (!state.weekly.claimed) state.weekly.claimed = {};
    return state.weekly;
  }

  function isVillageComplete() {
    return MAIN_BUILDING_IDS.every(id => getBuildingLevel(id) >= 3);
  }

  function isArea2Unlocked() {
    return state.owned.includes('bridge') && state.levelsCompleted >= 10;
  }

  // --------------------------------------------------------------------------
  // 4B. 40x40 BUILDABLE WORLD ENGINE (terrain, camera, placement, BFS pathfinding)
  // --------------------------------------------------------------------------
  function worldHash(x, y) {
    let n = (x * 374761393 + y * 668265263) ^ 0x5bf03635;
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }

  function getItemMaxCopies(item) {
    return item.category === 'building' ? 5 : 30;
  }

  function getOwnedCopyCount(id) {
    const w = ensureWorld();
    const placedCount = w.placed.filter(p => p.id === id).length;
    const storedCount = w.stored.filter(s => (typeof s === 'string' ? s === id : s.id === id)).length;
    return placedCount + storedCount;
  }

  function getCopyCost(item) {
    const count = getOwnedCopyCount(item.id);
    // Each extra copy costs 50% more!
    return Math.round(item.cost * Math.pow(1.5, count));
  }

  function getInstanceLevel(inst, id) {
    if (inst && typeof inst.level === 'number') return Math.max(1, Math.min(3, inst.level));
    return getBuildingLevel(id);
  }

  function getInstanceRemainingMs(inst, id) {
    if (inst && typeof inst.lastCollect === 'number') {
      return Math.max(0, WINDMILL_COOLDOWN_MS - (Date.now() - inst.lastCollect));
    }
    return id === 'windmill' ? getWindmillRemainingMs() : getItemRemainingMs(id);
  }

  function isWorldTileWater(tx, ty) {
    // Player-painted water tiles
    const w = state.world;
    if (w && w.water && w.water[`${tx},${ty}`]) return true;
    // Cozy central brook pond (21..24, 21..24) + gentle stream bend
    if (tx >= 21 && tx <= 24 && ty >= 21 && ty <= 24) return true;
    if (tx === 22 && ty >= 25 && ty <= 27) return true;
    if (tx === 25 && ty >= 22 && ty <= 23) return true;
    return false;
  }

  function getWorldPlotKey(tx, ty) {
    if (tx >= 12 && tx <= 27 && ty >= 12 && ty <= 27) return 'center';
    if (tx >= 12 && tx <= 27 && ty < 12) return 'north';
    if (tx >= 12 && tx <= 27 && ty > 27) return 'south';
    if (tx < 12) return 'west';
    return 'east';
  }

  function isWorldTileUnlocked(tx, ty) {
    if (tx < 0 || tx >= WORLD_N || ty < 0 || ty >= WORLD_N) return false;
    const w = ensureWorld();
    return w.unlockedPlots.includes(getWorldPlotKey(tx, ty));
  }

  function getGroundTileKey(tx, ty) {
    const w = ensureWorld();
    if (w.paths[`${tx},${ty}`]) {
      return worldHash(tx, ty) < 0.25 ? 'g_path_pebble' : 'g_path';
    }
    if (isWorldTileWater(tx, ty)) {
      return worldHash(tx, ty) < 0.22 ? 'g_water_lily' : 'g_water';
    }
    const h = worldHash(tx, ty);
    // Mostly plain & lush grass (~84%); flowers only occasionally (~16%)!
    if (h < 0.56) return 'g_grass';
    if (h < 0.84) return 'g_lush';
    if (h < 0.88) return 'g_flower_w';
    if (h < 0.92) return 'g_flower_p';
    if (h < 0.96) return 'g_flower_y';
    return 'g_flower_mix';
  }

  function defaultPlacedCoords(id) {
    const presets = {
      cottage:     { tx: 14, ty: 14 },
      windmill:    { tx: 22, ty: 14 },
      barn:        { tx: 14, ty: 20 },
      market:      { tx: 20, ty: 18 },
      bridge:      { tx: 21, ty: 22 },
      tree_autumn: { tx: 13, ty: 16 },
      tree_green:  { tx: 25, ty: 15 },
      bush_mixed:  { tx: 18, ty: 20 },
      lantern:     { tx: 19, ty: 17 },
      fence:       { tx: 15, ty: 17 },
    };
    return presets[id] || { tx: 18, ty: 18 };
  }

  function ensureWorld() {
    if (!state.world || typeof state.world !== 'object') {
      state.world = {
        migrated: true,
        placed: [],
        stored: [],
        paths: {
          '18,17': true, '19,17': true, '20,17': true,
          '18,18': true, '18,19': true, '18,20': true,
          '19,20': true, '20,20': true, '20,21': true, '20,22': true,
          '17,17': true, '16,17': true, '15,17': true,
        },
        unlockedPlots: ['center'],
        nextUid: 1,
      };
    }
    if (!Array.isArray(state.world.placed)) state.world.placed = [];
    if (!Array.isArray(state.world.stored)) state.world.stored = [];
    if (!state.world.paths || typeof state.world.paths !== 'object') state.world.paths = {};
    if (!state.world.water || typeof state.world.water !== 'object') state.world.water = {};
    if (!state.world.fences || typeof state.world.fences !== 'object') state.world.fences = {};
    if (!Array.isArray(state.world.unlockedPlots)) state.world.unlockedPlots = ['center'];
    if (!state.world.unlockedPlots.includes('center')) state.world.unlockedPlots.push('center');
    if (!state.world.nextUid) state.world.nextUid = state.world.placed.length + 1;

    // Migrate any old placed 'fence' decor pieces into w.fences (keeping ownership unlocked forever!)
    for (let i = state.world.placed.length - 1; i >= 0; i--) {
      const p = state.world.placed[i];
      if (p.id === 'fence') {
        const key = `${p.tx},${p.ty}`;
        if (!state.world.fences[key]) state.world.fences[key] = 'fence';
        state.world.placed.splice(i, 1);
      }
    }

    // Normalize existing placed copies to have their own per-copy level & lastCollect timer!
    for (const p of state.world.placed) {
      if (typeof p.level !== 'number') p.level = getBuildingLevel(p.id) || 1;
      if (typeof p.lastCollect !== 'number') {
        p.lastCollect = p.id === 'windmill'
          ? Math.max(state.itemTimers.windmill || 0, state.windmillLastCollect || 0)
          : (state.itemTimers[p.id] || 0);
      }
    }

    // Auto-migrate any existing owned items onto the 40x40 map so zero progress is ever lost!
    const existingIds = new Set([
      ...state.world.placed.map(p => p.id),
      ...state.world.stored.map(s => (typeof s === 'string' ? s : s.id)),
    ]);
    for (const id of state.owned) {
      if (!existingIds.has(id) && ITEM_FOOTPRINTS[id]) {
        const fp = ITEM_FOOTPRINTS[id];
        const pre = defaultPlacedCoords(id);
        let placedTx = pre.tx;
        let placedTy = pre.ty;
        if (!canPlaceWorldItemRaw(id, placedTx, placedTy, null, state.world)) {
          outer: for (let r = 13; r <= 25; r++) {
            for (let c = 13; c <= 25; c++) {
              if (canPlaceWorldItemRaw(id, c, r, null, state.world)) {
                placedTx = c; placedTy = r; break outer;
              }
            }
          }
        }
        state.world.placed.push({
          uid: state.world.nextUid++, id, tx: placedTx, ty: placedTy, w: fp.w, h: fp.h,
          level: getBuildingLevel(id) || 1,
          lastCollect: id === 'windmill' ? Math.max(state.itemTimers.windmill || 0, state.windmillLastCollect || 0) : (state.itemTimers[id] || 0),
        });
      }
    }
    return state.world;
  }

  function canPlaceWorldItemRaw(id, tx, ty, ignoreUid, world) {
    const fp = ITEM_FOOTPRINTS[id] || { w: 1, h: 1 };
    const isBridge = id === 'bridge';
    let touchesWater = false;
    for (let dy = 0; dy < fp.h; dy++) {
      for (let dx = 0; dx < fp.w; dx++) {
        const cx = tx + dx;
        const cy = ty + dy;
        if (cx < 0 || cx >= WORLD_N || cy < 0 || cy >= WORLD_N) return false;
        const plot = getWorldPlotKey(cx, cy);
        if (!world.unlockedPlots.includes(plot)) return false;
        const water = isWorldTileWater(cx, cy);
        if (water) touchesWater = true;
        if (!isBridge && water) return false;
        for (const p of world.placed) {
          if (p.uid === ignoreUid) continue;
          if (cx >= p.tx && cx < p.tx + p.w && cy >= p.ty && cy < p.ty + p.h) return false;
        }
      }
    }
    if (isBridge && !touchesWater) return true; // allow decorative bridge placement too
    return true;
  }

  function canPlaceWorldItem(id, tx, ty, ignoreUid = null) {
    return canPlaceWorldItemRaw(id, tx, ty, ignoreUid, ensureWorld());
  }

  function isWorldTileWalkable(tx, ty) {
    if (!isWorldTileUnlocked(tx, ty)) return false;
    const w = ensureWorld();
    // Fences block walking so closed enclosures work! Gates stay passable!
    const f = w.fences && w.fences[`${tx},${ty}`];
    if (f === 'fence') return false;
    // Bridges make water tiles walkable!
    const hasBridgeHere = w.placed.some(p => p.id === 'bridge' && tx >= p.tx && tx < p.tx + p.w && ty >= p.ty && ty < p.ty + p.h);
    if (isWorldTileWater(tx, ty) && !hasBridgeHere) return false;
    // Solid buildings block walking; decor (paths, flowers, lantern, bridge) stay walkable around edges
    for (const p of w.placed) {
      if (['cottage', 'windmill', 'barn', 'market'].includes(p.id)) {
        if (tx >= p.tx && tx < p.tx + p.w && ty >= p.ty && ty < p.ty + p.h) return false;
      }
    }
    return true;
  }

  const MAX_FENCES = 300;

  function drawFenceTile(ctx, tx, ty, kind, fences) {
    const px = tx * TILE_PX;
    const py = ty * TILE_PX;
    const cx = px + TILE_PX / 2;
    const cy = py + TILE_PX / 2;
    const hasN = Boolean(fences[`${tx},${ty - 1}`]);
    const hasS = Boolean(fences[`${tx},${ty + 1}`]);
    const hasE = Boolean(fences[`${tx + 1},${ty}`]);
    const hasW = Boolean(fences[`${tx - 1},${ty}`]);

    ctx.save();
    if (kind === 'gate') {
      // Passable timber Gate: sturdy side posts + warm arched crossbar + latch
      const horiz = hasE || hasW || (!hasN && !hasS);
      ctx.fillStyle = '#7e3f16';
      ctx.strokeStyle = '#3b1907';
      ctx.lineWidth = 2.5;
      if (horiz) {
        ctx.fillRect(px + 2, cy - 16, 10, 28);
        ctx.strokeRect(px + 2, cy - 16, 10, 28);
        ctx.fillRect(px + TILE_PX - 12, cy - 16, 10, 28);
        ctx.strokeRect(px + TILE_PX - 12, cy - 16, 10, 28);
        // Lighter swinging gate slats
        ctx.fillStyle = '#d99a4e';
        ctx.fillRect(px + 12, cy - 7, TILE_PX - 24, 5);
        ctx.strokeRect(px + 12, cy - 7, TILE_PX - 24, 5);
        ctx.fillRect(px + 12, cy + 2, TILE_PX - 24, 5);
        ctx.strokeRect(px + 12, cy + 2, TILE_PX - 24, 5);
        // Gold latch
        ctx.fillStyle = '#ffd84d';
        ctx.beginPath();
        ctx.arc(cx + 6, cy - 1, 3, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(cx - 14, py + 2, 28, 10);
        ctx.strokeRect(cx - 14, py + 2, 28, 10);
        ctx.fillRect(cx - 14, py + TILE_PX - 12, 28, 10);
        ctx.strokeRect(cx - 14, py + TILE_PX - 12, 28, 10);
        ctx.fillStyle = '#d99a4e';
        ctx.fillRect(cx - 5, py + 12, 10, TILE_PX - 24);
        ctx.strokeRect(cx - 5, py + 12, 10, TILE_PX - 24);
      }
      ctx.restore();
      return;
    }

    // Auto-connecting wooden Fence (straight H/V, corner, T, cross, or end post!)
    const drawRail = (x1, y1, x2, y2) => {
      ctx.strokeStyle = '#3b1907';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.strokeStyle = '#b96e2c';
      ctx.lineWidth = 5.5;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };

    if (hasE) { drawRail(cx, cy - 6, px + TILE_PX, cy - 6); drawRail(cx, cy + 4, px + TILE_PX, cy + 4); }
    if (hasW) { drawRail(px, cy - 6, cx, cy - 6); drawRail(px, cy + 4, cx, cy + 4); }
    if (hasN) { drawRail(cx, py, cx, cy + 2); }
    if (hasS) { drawRail(cx, cy - 4, cx, py + TILE_PX); }

    // Center timber post (always drawn so corners, Ts, crosses & isolated ends look crisp!)
    ctx.fillStyle = '#99521e';
    ctx.strokeStyle = '#3b1907';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(cx - 6, cy - 16, 12, 26, 3);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#d48b42';
    ctx.fillRect(cx - 4, cy - 14, 8, 5);
    ctx.restore();
  }

  // BFS shortest-path around buildings and water on the 40x40 grid!
  function findPathBFS(sx, sy, gx, gy, maxNodes = 420) {
    sx = Math.max(0, Math.min(WORLD_N - 1, sx));
    sy = Math.max(0, Math.min(WORLD_N - 1, sy));
    gx = Math.max(0, Math.min(WORLD_N - 1, gx));
    gy = Math.max(0, Math.min(WORLD_N - 1, gy));
    if (sx === gx && sy === gy) return [{ tx: gx, ty: gy }];
    const queue = [[sx, sy]];
    const visited = new Set([`${sx},${sy}`]);
    const parent = {};
    let steps = 0;
    const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
    while (queue.length > 0 && steps++ < maxNodes) {
      const [cx, cy] = queue.shift();
      if (cx === gx && cy === gy) {
        const path = [];
        let cur = `${gx},${gy}`;
        while (cur && cur !== `${sx},${sy}`) {
          const [px, py] = cur.split(',').map(Number);
          path.unshift({ tx: px, ty: py });
          cur = parent[cur];
        }
        return path;
      }
      for (const [dx, dy] of dirs) {
        const nx = cx + dx;
        const ny = cy + dy;
        const key = `${nx},${ny}`;
        if (visited.has(key)) continue;
        if (!isWorldTileWalkable(nx, ny) && !(nx === gx && ny === gy)) continue;
        visited.add(key);
        parent[key] = `${cx},${cy}`;
        queue.push([nx, ny]);
      }
    }
    return [];
  }

  function clampCamera() {
    const z = Math.max(0.55, Math.min(1.8, state.cam.zoom));
    state.cam.zoom = z;
    const halfW = (STAGE_W / 2) / z;
    const halfH = (STAGE_H / 2) / z;
    if (halfW * 2 >= WORLD_PX) state.cam.x = WORLD_PX / 2;
    else state.cam.x = Math.max(halfW, Math.min(WORLD_PX - halfW, state.cam.x));
    if (halfH * 2 >= WORLD_PX) state.cam.y = WORLD_PX / 2;
    else state.cam.y = Math.max(halfH, Math.min(WORLD_PX - halfH, state.cam.y));
  }

  function screenToWorld(sx, sy) {
    clampCamera();
    return {
      x: (sx - STAGE_W / 2) / state.cam.zoom + state.cam.x,
      y: (sy - STAGE_H / 2) / state.cam.zoom + state.cam.y,
    };
  }

  function worldToTile(wx, wy) {
    return {
      tx: Math.floor(wx / TILE_PX),
      ty: Math.floor(wy / TILE_PX),
    };
  }

  function createEmptyBoard() {
    return Array.from({ length: GRID_N }, () => Array(GRID_N).fill(null));
  }

  function rng() {
    if (state.mode === 'daily' && state.dailyRng) return state.dailyRng();
    return Math.random();
  }

  function pick(arr) {
    return arr[Math.floor(rng() * arr.length)];
  }

  // --------------------------------------------------------------------------
  // 5. STAGED IMAGE LOADING (Logo -> Home Screen -> Background Shop/Village)
  // --------------------------------------------------------------------------
  const images = {};
  const HOME_ASSET_KEYS = ['bg', 'ui', 'chars', 'tiles', 'nature'];
  const BG_ASSET_KEYS = ['buildings', 'ground'];

  function loadSingleAsset(key, onSuccess, onError) {
    const src = ASSET_FILES[key];
    if (!src) { onSuccess(); return; }
    const existing = images[key];
    if (existing && existing.complete && existing.naturalWidth > 0) {
      onSuccess();
      return;
    }
    const img = new Image();
    img.onload = () => {
      images[key] = img;
      onSuccess();
    };
    img.onerror = () => {
      console.error('Failed to load asset:', src);
      onError(src);
    };
    img.src = src;
    images[key] = img;
  }

  function loadAllAssets(onDone) {
    const screenEl = document.getElementById('boot-screen');
    const fillEl = document.getElementById('boot-bar-fill');
    const statusEl = document.getElementById('boot-status');
    const errBox = document.getElementById('boot-error');
    const errText = document.getElementById('boot-error-text');
    const retryBtn = document.getElementById('boot-retry-btn');

    const totalRequired = 1 + HOME_ASSET_KEYS.length; // logo + home screen assets
    let loaded = 0;
    let failedFiles = [];

    const setProgress = (pct, label) => {
      if (fillEl) fillEl.style.width = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
      if (statusEl && label) statusEl.textContent = label;
    };

    const showError = () => {
      if (statusEl) statusEl.textContent = 'Could not load game assets.';
      if (errText) errText.textContent = `Failed to load: ${failedFiles.join(', ')}`;
      if (errBox) errBox.classList.add('is-visible');
    };

    const startBackgroundLoad = () => {
      BG_ASSET_KEYS.forEach(key => {
        loadSingleAsset(key, () => {}, () => {
          // Retry once quietly in background if a non-blocking asset hiccups
          setTimeout(() => loadSingleAsset(key, () => {}, () => {}), 1500);
        });
      });
    };

    const runPhase2 = () => {
      let pending = HOME_ASSET_KEYS.length;
      if (pending === 0) {
        finishBoot();
        return;
      }
      HOME_ASSET_KEYS.forEach(key => {
        loadSingleAsset(
          key,
          () => {
            loaded++;
            setProgress((loaded / totalRequired) * 100, 'Loading village...');
            pending--;
            if (pending === 0) {
              if (failedFiles.length > 0) showError();
              else finishBoot();
            }
          },
          src => {
            failedFiles.push(src);
            pending--;
            if (pending === 0) showError();
          }
        );
      });
    };

    const finishBoot = () => {
      setProgress(100, 'Loading village...');
      onDone();
      // Fade smoothly into the Home screen
      if (screenEl) {
        screenEl.classList.add('is-hidden');
        setTimeout(() => { if (screenEl.parentNode) screenEl.remove(); }, 500);
      }
      // Load Shop & Village buildings in the background afterwards
      startBackgroundLoad();
    };

    const startLoad = () => {
      failedFiles = [];
      loaded = 0;
      if (errBox) errBox.classList.remove('is-visible');
      setProgress(0, 'Loading village...');

      // Phase 1: preload logo FIRST so it appears right away on the loading screen
      loadSingleAsset(
        'logo',
        () => {
          loaded++;
          setProgress((loaded / totalRequired) * 100, 'Loading village...');
          runPhase2();
        },
        src => {
          failedFiles.push(src);
          showError();
        }
      );
    };

    if (retryBtn) {
      retryBtn.onclick = () => startLoad();
    }
    startLoad();
  }

  function drawSprite(ctx, key, dx, dy, dw, dh) {
    const def = SPRITES[key];
    if (!def) return;
    const img = images[def[0]];
    if (!img || !img.complete || img.naturalWidth === 0) return;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, def[1], def[2], def[3], def[4], Math.round(dx), Math.round(dy), Math.round(dw), Math.round(dh));
  }

  // Draw sprite keeping exact aspect ratio inside box (dx, dy, boxW, boxH)
  function drawSpriteFit(ctx, key, cx, cy, maxW, maxH, anchor = 'center') {
    const def = SPRITES[key];
    if (!def) return { x: cx, y: cy, w: 0, h: 0 };
    const sw = def[3];
    const sh = def[4];
    const scale = Math.min(maxW / sw, maxH / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    const x = cx - dw / 2;
    const y = anchor === 'bottom' ? cy - dh : anchor === 'top' ? cy : cy - dh / 2;
    drawSprite(ctx, key, x, y, dw, dh);
    return { x, y, w: dw, h: dh };
  }

  // Create a standalone crisp <canvas> thumbnail of a sprite for DOM popups
  function createSpriteCanvas(key, maxSize = 64) {
    const def = SPRITES[key];
    const c = document.createElement('canvas');
    if (!def) return c;
    const sw = def[3];
    const sh = def[4];
    const scale = Math.min(maxSize / sw, maxSize / sh);
    c.width = Math.max(1, Math.round(sw * scale));
    c.height = Math.max(1, Math.round(sh * scale));
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    const img = images[def[0]];
    if (img && img.complete && img.naturalWidth > 0) {
      g.drawImage(img, def[1], def[2], sw, sh, 0, 0, c.width, c.height);
    }
    return c;
  }

  function drawCoverBackground(ctx) {
    const bg = images.bg;
    if (!bg || !bg.complete) return;
    ctx.imageSmoothingEnabled = false;
    const scale = Math.max(STAGE_W / bg.naturalWidth, STAGE_H / bg.naturalHeight);
    const dw = bg.naturalWidth * scale;
    const dh = bg.naturalHeight * scale;
    ctx.drawImage(bg, (STAGE_W - dw) / 2, (STAGE_H - dh) / 2, dw, dh);
  }

  function drawOutlinedText(ctx, text, x, y, size, fill = '#fff8e8', stroke = '#4a230e', align = 'center', strokeW = 4) {
    // Guarantee >= 11px displayed height at 800x450 (scale 450/960 = 0.46875 -> 24 logical px = 11.25px!)
    const effSize = Math.max(24, size);
    ctx.font = `900 ${effSize}px "Trebuchet MS", "Segoe UI Rounded", system-ui, sans-serif`;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(3.5, strokeW);
    ctx.strokeStyle = stroke;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = fill;
    ctx.fillText(text, x, y);
  }

  // --------------------------------------------------------------------------
  // 6. LAYOUT GEOMETRY (9:16 portrait = 540x960 logical coordinates)
  // --------------------------------------------------------------------------
  const LAYOUT = (() => {
    const boardDrawW = 492;
    const boardDef = SPRITES.board_frame;
    const boardDrawH = Math.round(boardDrawW * (boardDef[4] / boardDef[3]));
    const boardX = Math.round((STAGE_W - boardDrawW) / 2);
    const boardY = 238;
    const scaleB = boardDrawW / boardDef[3];
    const gridX = boardX + BOARD_INNER_REL.rx * scaleB;
    const gridY = boardY + BOARD_INNER_REL.ry * scaleB;
    const gridW = BOARD_INNER_REL.rw * scaleB;
    const gridH = BOARD_INNER_REL.rh * scaleB;
    const cellW = gridW / GRID_N;
    const cellH = gridH / GRID_N;

    const trayDef = SPRITES.tray_panel;
    const trayW = 504;
    const trayH = Math.round(trayW * (trayDef[4] / trayDef[3]));
    const trayX = Math.round((STAGE_W - trayW) / 2);
    const trayY = 724;
    const scaleT = trayW / trayDef[3];
    const traySlots = TRAY_SLOTS_REL.map(s => ({
      x: trayX + s.rx * scaleT,
      y: trayY + s.ry * scaleT,
      w: s.rw * scaleT,
      h: s.rh * scaleT,
    }));

    // Compact Barn Hold slot right beside tray when Barn is owned (resizes tray cleanly inside getTrayMetrics())
    const holdSlot = { x: 422, y: 734, w: 102, h: 124 };

    return {
      boardX, boardY, boardW: boardDrawW, boardH: boardDrawH,
      gridX, gridY, gridW, gridH, cellW, cellH,
      trayX, trayY, trayW, trayH, traySlots, holdSlot,
      topBar: { x: 14, y: 14, w: 512, h: 66 },
      banner: { x: 26, y: 132, w: 488, h: 100 },
      topTargets: {
        coins: { x: 88, y: 47 },
        wood: { x: 228, y: 47 },
        flowers: { x: 368, y: 47 },
      },
    };
  })();

  function getTrayMetrics() {
    const hasBarn = state.owned.includes('barn');
    const trayDef = SPRITES.tray_panel;
    const trayW = hasBarn ? 394 : 504;
    const trayH = hasBarn ? 142 : Math.round(trayW * (trayDef[4] / trayDef[3]));
    const trayX = hasBarn ? 16 : Math.round((STAGE_W - trayW) / 2);
    const trayY = hasBarn ? 734 : 724;
    const scaleX = trayW / trayDef[3];
    const scaleY = trayH / trayDef[4];
    const slots = TRAY_SLOTS_REL.map(s => ({
      x: trayX + s.rx * scaleX,
      y: trayY + s.ry * scaleY,
      w: s.rw * scaleX,
      h: s.rh * scaleY,
    }));
    const holdSlot = { x: 422, y: 734, w: 102, h: 142 };
    return { hasBarn, trayX, trayY, trayW, trayH, slots, holdSlot };
  }

  // --------------------------------------------------------------------------
  // 7. QUEST, BOARD & BLOCK GENERATION
  // --------------------------------------------------------------------------
  function makeQuest(level, isDaily = false, isHard = false) {
    const order = ['fox', 'bunny', 'bear'];
    const hasCottage = state.owned.includes('cottage');
    const cottageLvl = getBuildingLevel('cottage');
    const villager = isDaily
      ? order[hashString(state.dailyKey) % order.length]
      : order[(level - 1) % order.length];

    // Cottage unlocks the new 'meal' (Chicken) request type!
    const tileType = isDaily
      ? ['flower', 'wood'][(hashString(state.dailyKey) >> 2) % 2]
      : hasCottage && level % 3 === 0
        ? 'meal'
        : (level % 2 === 1 ? 'flower' : 'wood');

    const baseTarget = isDaily ? 7 : Math.min(18, 4 + level * 2);
    const target = isHard ? baseTarget + 6 : baseTarget;
    const cottageBonus = hasCottage && tileType === 'meal'
      ? (cottageLvl === 3 ? 35 : cottageLvl === 2 ? 15 : 0)
      : 0;
    const hardBonus = isHard ? 80 : 0;
    return {
      villager,
      tileType,
      target,
      current: 0,
      rewardCoins: (isDaily ? 100 : 40 + level * 15) + cottageBonus + hardBonus,
      completed: false,
      label: `${VILLAGERS[villager].name} wants ${target} ${(tileType === 'wood' || tileType === 'meal') ? TILE_META[tileType].label.toLowerCase() : TILE_META[tileType].label.toLowerCase() + (target > 1 ? 's' : '')}!`,
    };
  }

  function makeBlock() {
    const shape = pick(SHAPES);
    // Favor quest tile slightly so goals feel cozy and rewarding!
    const questType = state.quest?.tileType || 'flower';
    const r = rng();
    const type = r < 0.44 ? questType : r < 0.76 ? 'flower' : r < 0.92 ? 'wood' : 'meal';
    const cols = Math.max(...shape.map(p => p[0])) + 1;
    const rows = Math.max(...shape.map(p => p[1])) + 1;
    return { shape, type, cols, rows, scale: 1 };
  }

  function spawnTray() {
    state.tray = [makeBlock(), makeBlock(), makeBlock()];
    checkBoardFull();
  }

  function seedInitialBoard(isDaily = false, isHard = false) {
    const b = createEmptyBoard();
    const prefillCount = isHard ? 18 : isDaily ? 14 : 10;
    let placed = 0;
    let guard = 0;
    while (placed < prefillCount && guard < 120) {
      guard++;
      const r = Math.floor(rng() * GRID_N);
      const c = Math.floor(rng() * GRID_N);
      if (b[r][c]) continue;
      // Leave center open and don't auto-complete a line
      const rowCount = b[r].filter(Boolean).length;
      let colCount = 0;
      for (let rr = 0; rr < GRID_N; rr++) if (b[rr][c]) colCount++;
      if (rowCount >= 5 || colCount >= 5) continue;
      const t = rng() < 0.5 ? 'flower' : rng() < 0.85 ? 'wood' : 'meal';
      b[r][c] = t;
      placed++;
    }
    return b;
  }

  function startClassicGame(fresh = false) {
    if (state.mode === 'daily') {
      state.mode = 'classic';
      if (state.classicBackup && !fresh) {
        state.board = state.classicBackup.board;
        state.tray = state.classicBackup.tray;
        state.quest = state.classicBackup.quest;
        state.heldBlock = state.classicBackup.heldBlock || null;
        state.classicBackup = null;
      }
    }
    state.dailyRng = null;
    if (fresh || !state.quest || state.quest.completed || !state.tray || state.tray.every(t => !t)) {
      state.board = seedInitialBoard(false);
      state.quest = makeQuest(state.level, false);
      spawnTray();
    }
    state.screen = 'game';
    state.modal = null;
    clearOverlayDOM();
    saveNow();
  }

  function startHardGame() {
    state.mode = 'hard';
    state.dailyRng = null;
    state.board = seedInitialBoard(false, true);
    state.quest = makeQuest(state.level, false, true);
    state.tray = [makeBlock(), makeBlock(), makeBlock()];
    state.screen = 'game';
    state.modal = null;
    clearOverlayDOM();
    showToast('Snowy Hard Puzzle! +80 bonus coins');
    saveNow();
  }

  function startDailyGame() {
    if (state.mode === 'classic') {
      state.classicBackup = {
        board: state.board.map(row => row.slice()),
        tray: state.tray.slice(),
        quest: state.quest ? { ...state.quest } : null,
        heldBlock: state.heldBlock ? { ...state.heldBlock } : null,
      };
    }
    state.mode = 'daily';
    state.dailyKey = getTodayKey();
    state.dailyRng = mulberry32(hashString('bloomstead-daily-' + state.dailyKey));
    state.board = seedInitialBoard(true);
    state.quest = makeQuest(state.level, true);
    state.tray = [makeBlock(), makeBlock(), makeBlock()];
    state.heldBlock = null;
    state.screen = 'game';
    state.modal = null;
    clearOverlayDOM();
    showToast(`Daily Puzzle • ${state.dailyKey}`);
  }

  function canPlace(block, row, col) {
    if (!block) return false;
    for (const [dc, dr] of block.shape) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || r >= GRID_N || c < 0 || c >= GRID_N) return false;
      if (state.board[r][c] !== null) return false;
    }
    return true;
  }

  function getClearingLinesAfterPlace(block, row, col) {
    const temp = state.board.map(r => r.slice());
    for (const [dc, dr] of block.shape) {
      temp[row + dr][col + dc] = block.type;
    }
    const rows = [];
    const cols = [];
    for (let r = 0; r < GRID_N; r++) {
      if (temp[r].every(cell => cell !== null)) rows.push(r);
    }
    for (let c = 0; c < GRID_N; c++) {
      let full = true;
      for (let r = 0; r < GRID_N; r++) {
        if (temp[r][c] === null) { full = false; break; }
      }
      if (full) cols.push(c);
    }
    return { rows, cols };
  }

  function canAnyTrayBlockFit() {
    const candidates = [...state.tray];
    if (state.owned.includes('barn') && state.heldBlock) candidates.push(state.heldBlock);
    for (const block of candidates) {
      if (!block) continue;
      for (let r = 0; r < GRID_N; r++) {
        for (let c = 0; c < GRID_N; c++) {
          if (canPlace(block, r, c)) return true;
        }
      }
    }
    return false;
  }

  function checkBoardFull() {
    if (state.quest && state.quest.completed) return;
    if (state.tray.some(b => b !== null) && !canAnyTrayBlockFit()) {
      setTimeout(() => {
        if (state.screen === 'game' && !state.modal && !canAnyTrayBlockFit()) {
          state.modal = 'boardFull';
        PG.levelFailed(state.level);
          AudioFX.gameOver();
          renderBoardFullOverlay();
        }
      }, 360);
    }
  }

  function placeBlock(slotIdx, row, col, fromHold = false) {
    const block = fromHold ? state.heldBlock : state.tray[slotIdx];
    if (!canPlace(block, row, col)) return false;

    for (const [dc, dr] of block.shape) {
      state.board[row + dr][col + dc] = block.type;
      const cx = LAYOUT.gridX + (col + dc + 0.5) * LAYOUT.cellW;
      const cy = LAYOUT.gridY + (row + dr + 0.5) * LAYOUT.cellH;
      spawnSparkle(cx, cy, 0.55);
    }
    if (fromHold) {
      state.heldBlock = null;
      const holdBonus = getBarnHoldBonus();
      if (holdBonus > 0) {
        state.coins += holdBonus;
        state.popups.push({ text: `Barn +${holdBonus}!`, x: STAGE_W / 2, y: LAYOUT.gridY + 72, life: 0.9, max: 0.9 });
      }
    } else {
      state.tray[slotIdx] = null;
    }
    state.totalBlocks += 1;
    ensureWeekly().blocks += 1;
    state.score += block.shape.length * 5;
    if (state.score > state.bestScore) state.bestScore = state.score;
    AudioFX.snap();

    // Check full rows and columns
    const clearRows = [];
    const clearCols = [];
    for (let r = 0; r < GRID_N; r++) {
      if (state.board[r].every(cell => cell !== null)) clearRows.push(r);
    }
    for (let c = 0; c < GRID_N; c++) {
      let full = true;
      for (let r = 0; r < GRID_N; r++) if (state.board[r][c] === null) { full = false; break; }
      if (full) clearCols.push(c);
    }

    const lines = clearRows.length + clearCols.length;
    if (lines > 0) {
      const toClear = new Set();
      clearRows.forEach(r => { for (let c = 0; c < GRID_N; c++) toClear.add(`${r},${c}`); });
      clearCols.forEach(c => { for (let r = 0; r < GRID_N; r++) toClear.add(`${r},${c}`); });

      let earnedCoins = lines * 12;
      let earnedQuest = 0;
      toClear.forEach(key => {
        const [r, c] = key.split(',').map(Number);
        const type = state.board[r][c];
        if (!type) return;
        const meta = TILE_META[type];
        const cx = LAYOUT.gridX + (c + 0.5) * LAYOUT.cellW;
        const cy = LAYOUT.gridY + (r + 0.5) * LAYOUT.cellH;
        spawnSparkle(cx, cy, 0.95);

        earnedCoins += meta.coins;
        if (meta.res === 'flowers') state.flowers += 1;
        else if (meta.res === 'wood') state.wood += 1;
        else if (meta.res === 'apples') state.apples += 1;

        if (state.quest && !state.quest.completed && state.quest.tileType === type) {
          earnedQuest += 1;
        }

        // Flying resource sprite up to the top bar
        const target = meta.res === 'wood' ? LAYOUT.topTargets.wood : LAYOUT.topTargets.flowers;
        spawnFlyer(meta.icon, cx, cy, target.x, target.y, meta.res === 'wood' ? 'wood' : 'flowers');
        state.board[r][c] = null;
      });

      // Bonus flying coin!
      spawnFlyer('icon_coin', LAYOUT.gridX + LAYOUT.gridW / 2, LAYOUT.gridY + LAYOUT.gridH / 2, LAYOUT.topTargets.coins.x, LAYOUT.topTargets.coins.y, 'coins');

      state.coins += earnedCoins;
      state.totalLines += lines;
      ensureWeekly().lines += lines;
      state.score += lines * 100 * (lines > 1 ? lines : 1);
      if (state.score > state.bestScore) state.bestScore = state.score;
      state.boardShake = Math.min(8, 3 + lines * 2);
      AudioFX.clear(lines);

      if (lines > 1) {
        state.popups.push({ text: `${lines}× Combo! +${earnedCoins}`, x: STAGE_W / 2, y: LAYOUT.gridY + 40, life: 1.1, max: 1.1 });
      } else {
        state.popups.push({ text: `+${earnedCoins} Coins!`, x: STAGE_W / 2, y: LAYOUT.gridY + 40, life: 0.95, max: 0.95 });
      }

      if (state.quest && !state.quest.completed && earnedQuest > 0) {
        state.quest.current = Math.min(state.quest.target, state.quest.current + earnedQuest);
        state.villagerHop[state.quest.villager] = 1;
        if (state.quest.current >= state.quest.target) {
          completeQuest();
        }
      }
    }

    if (state.tray.every(t => t === null)) {
      spawnTray();
    } else {
      checkBoardFull();
    }
    saveNow();
    return true;
  }

  function completeQuest() {
    state.quest.completed = true;
    const baseCoins = state.quest.rewardCoins;
    const decorBonus = getDecorBonus();
    const bridgeBonus = isArea2Unlocked() ? getBridgeBonus() : 0;
    const rewardCoins = baseCoins + decorBonus + bridgeBonus;
    const rewardRes = 3 + (state.mode === 'daily' ? 2 : 0);
    state.coins += rewardCoins;
    state.flowers += rewardRes;
    state.wood += rewardRes;
    state.levelsCompleted += 1;
    ensureWeekly().levels += 1;
    if (state.winterOwned.includes('w_cottage')) {
      state.coins += 15;
      rewardCoins += 15;
    }
    state.lastReward = {
      coins: rewardCoins,
      flowers: rewardRes,
      wood: rewardRes,
      apples: 1,
      decorBonus,
      bridgeBonus,
    };
    state.apples += 1;
    if (state.mode === 'daily') {
      state.dailyCompleted[state.dailyKey] = true;
    } else {
      state.level += 1;
    }
    saveNow();
    // Wait for smooth progress bar fill animation to finish before opening Level Complete
    const waitForBar = () => {
      if (state.screen !== 'game') return;
      if (state.questDisplayFrac < 0.995) {
        setTimeout(waitForBar, 40);
        return;
      }
      setTimeout(() => {
        if (state.screen === 'game') {
          state.modal = 'levelComplete';
          PG.levelCompleted(state.level);
          AudioFX.levelWin();
          renderLevelCompleteOverlay();
        }
      }, 220);
    };
    waitForBar();
  }

  // --------------------------------------------------------------------------
  // 8. PARTICLE & JUICE SYSTEMS (leaves, sparkles, flying resources, popups)
  // --------------------------------------------------------------------------
  const LEAF_KEYS = ['leaf_red', 'leaf_maple', 'leaf_yellow', 'leaf_orange'];

  function initLeaves() {
    state.leaves = [];
    for (let i = 0; i < 6; i++) {
      state.leaves.push({
        key: LEAF_KEYS[i % LEAF_KEYS.length],
        x: Math.random() * STAGE_W,
        y: Math.random() * STAGE_H,
        vx: -8 + Math.random() * 16,
        vy: 14 + Math.random() * 14,
        sway: Math.random() * Math.PI * 2,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 1.1,
        size: 16 + Math.random() * 12,
      });
    }
    state.smoke = [];
    for (let i = 0; i < 5; i++) {
      state.smoke.push({
        x: 92 + (Math.random() - 0.5) * 8,
        y: 285 - i * 24,
        r: 7 + i * 2.5,
        vy: 14 + Math.random() * 8,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.45 - i * 0.07,
      });
    }
    state.butterflies = [
      { x: 145, y: 410, vx: 16, phase: 0.4, color: '#ffe47a' },
      { x: 390, y: 385, vx: -14, phase: 2.1, color: '#ffd0e0' },
      { x: 255, y: 435, vx: 12, phase: 4.0, color: '#fff3c4' },
    ];
  }

  function spawnSparkle(x, y, scale = 1) {
    state.sparkles.push({
      key: Math.random() < 0.5 ? 'sparkle_a' : 'sparkle_b',
      x, y,
      life: 0.48,
      max: 0.48,
      size: 56 * scale,
    });
  }

  function spawnFlyer(icon, x, y, tx, ty, barKey) {
    state.flyers.push({
      icon, x, y, sx: x, sy: y, tx, ty,
      t: 0,
      dur: 0.55 + Math.random() * 0.2,
      barKey,
    });
  }

  function updateFX(dt) {
    state.time += dt;
    if (state.boardShake > 0) state.boardShake = Math.max(0, state.boardShake - dt * 24);

    // Falling leaves
    for (const l of state.leaves) {
      l.sway += dt * 1.4;
      l.x += (l.vx + Math.sin(l.sway) * 16) * dt;
      l.y += l.vy * dt;
      l.rot += l.vrot * dt;
      if (l.y > STAGE_H + 30) {
        l.y = -24;
        l.x = Math.random() * STAGE_W;
      }
      if (l.x < -30) l.x = STAGE_W + 25;
      if (l.x > STAGE_W + 30) l.x = -25;
    }

    // Chimney smoke & butterflies (Home cozy atmosphere)
    for (const s of state.smoke) {
      s.phase += dt * 1.2;
      s.y -= s.vy * dt;
      s.x += Math.sin(s.phase) * 9 * dt;
      s.r += dt * 4.5;
      s.alpha -= dt * 0.085;
      if (s.alpha <= 0 || s.y < 60) {
        s.x = 314 + (Math.random() - 0.5) * 6;
        s.y = 118;
        s.r = 7;
        s.alpha = 0.5;
      }
    }
    for (const b of state.butterflies) {
      b.phase += dt * 11;
      b.x += b.vx * dt;
      b.y += Math.sin(state.time * 2.1 + b.phase * 0.1) * 14 * dt;
      if (b.x < 40) { b.x = 40; b.vx = Math.abs(b.vx); }
      if (b.x > STAGE_W - 40) { b.x = STAGE_W - 40; b.vx = -Math.abs(b.vx); }
      b.y = Math.max(290, Math.min(485, b.y));
    }

    // Periodic cozy Home idle moment (hop, wave/tilt, or heart bubble)
    if (state.screen === 'home' && !state.modal) {
      if (state.homeIdle.timer > 0) {
        state.homeIdle.timer = Math.max(0, state.homeIdle.timer - dt);
        if (state.homeIdle.timer === 0) state.homeIdle.actor = null;
      } else {
        state.homeIdle.nextAt -= dt;
        if (state.homeIdle.nextAt <= 0) {
          const ids = ['fox', 'bunny', 'bear'];
          const kinds = ['hop', 'wave', 'heart'];
          state.homeIdle.actor = ids[Math.floor(Math.random() * ids.length)];
          state.homeIdle.kind = kinds[Math.floor(Math.random() * kinds.length)];
          state.homeIdle.timer = 1.85;
          state.homeIdle.nextAt = 2.6 + Math.random() * 2.0;
          if (state.homeIdle.kind === 'hop') {
            state.villagerHop[state.homeIdle.actor] = 0.85;
          }
        }
      }
      if (state.homeGreeting.timer > 0) {
        state.homeGreeting.timer = Math.max(0, state.homeGreeting.timer - dt);
        if (state.homeGreeting.timer === 0) state.homeGreeting.actor = null;
      }
    }

    // Sparkles
    for (let i = state.sparkles.length - 1; i >= 0; i--) {
      state.sparkles[i].life -= dt;
      if (state.sparkles[i].life <= 0) state.sparkles.splice(i, 1);
    }

    // Flying resources
    for (let i = state.flyers.length - 1; i >= 0; i--) {
      const f = state.flyers[i];
      f.t += dt / f.dur;
      if (f.t >= 1) {
        if (state.topBarPop[f.barKey] !== undefined) state.topBarPop[f.barKey] = 1;
        state.flyers.splice(i, 1);
      } else {
        const u = 1 - Math.pow(1 - f.t, 3);
        const arc = Math.sin(f.t * Math.PI) * -55;
        f.x = f.sx + (f.tx - f.sx) * u;
        f.y = f.sy + (f.ty - f.sy) * u + arc;
      }
    }

    // Floating popups
    for (let i = state.popups.length - 1; i >= 0; i--) {
      const p = state.popups[i];
      p.life -= dt;
      p.y -= 36 * dt;
      if (p.life <= 0) state.popups.splice(i, 1);
    }

    // Decay villager hops, top bar pops, and building pop-in animations
    ['fox', 'bunny', 'bear'].forEach(k => {
      if (state.villagerHop[k] > 0) state.villagerHop[k] = Math.max(0, state.villagerHop[k] - dt * 2.8);
    });
    ['coins', 'wood', 'flowers'].forEach(k => {
      if (state.topBarPop[k] > 0) state.topBarPop[k] = Math.max(0, state.topBarPop[k] - dt * 4);
    });
    Object.keys(state.popInAnims).forEach(id => {
      state.popInAnims[id] = Math.max(0, state.popInAnims[id] - dt * 1.75);
      if (state.popInAnims[id] <= 0) delete state.popInAnims[id];
    });

    // Update living Village actors (BFS pathfinding on 40x40 world, plus Area 2/Snowy wandering)
    if (state.screen === 'village') {
      if (state.villageArea === 1) updateWorldActors(dt);
      else updateVillageActors(dt);
    }
  }

  function getSafeVillageSpot(item, sideOffset = 0) {
    // Safe ground position just in front of each building/decor (stays inside meadow, never overlaps buttons!)
    if (!item) return { x: 140 + Math.random() * 260, y: 620 + Math.random() * 170 };
    const offsets = {
      cottage: { dx: 0, dy: 42 },
      windmill: { dx: -14, dy: 46 },
      barn: { dx: -8, dy: 46 },
      market: { dx: 0, dy: 48 },
      bridge: { dx: -52, dy: 24 },
      tree_autumn: { dx: 18, dy: 34 },
      tree_green: { dx: -18, dy: 34 },
      bush_mixed: { dx: 0, dy: 34 },
      lantern: { dx: 28, dy: 28 },
      fence: { dx: 0, dy: 28 },
      pond: { dx: -76, dy: 40 },
    };
    const off = offsets[item.id] || { dx: 0, dy: 34 };
    return {
      x: Math.max(58, Math.min(STAGE_W - 58, item.village.x + off.dx + sideOffset)),
      y: Math.max(465, Math.min(826, item.village.y + off.dy)),
    };
  }

  // Defined central meadow path hubs so characters walk along natural paths between owned buildings
  function buildPath(ax, ay, bx, by) {
    const midY = 610;
    const pts = [];
    if (Math.abs(ay - by) > 130 && Math.abs(ax - bx) > 110) {
      pts.push({ x: (ax + bx) * 0.5, y: midY });
    }
    pts.push({ x: bx, y: by });
    return pts;
  }

  function assignActorToItem(actor, item, isBuddy = false) {
    const lvl = item.category === 'building' ? getBuildingLevel(item.id) : 1;
    const sideOff = isBuddy ? 44 : 0;
    const pt = getSafeVillageSpot(item, sideOff);
    actor.targetItem = item.id;
    actor.buddy = isBuddy;
    actor.wp = buildPath(actor.x, actor.y, pt.x, pt.y);
    actor.tx = actor.wp[0].x;
    actor.ty = actor.wp[0].y;
    actor.state = 'walk';
    actor.indoorAt = null;
    actor.enterProg = 0;
    actor.actionFx = 0;
    actor.carrying = null;

    if (item.id === 'windmill') {
      actor.carrying = 'icon_wood';
      actor.bubble = 'icon_coin';
    } else if (item.id === 'barn') {
      actor.carrying = 'icon_wood';
      actor.bubble = 'icon_wood';
    } else if (item.id === 'market') {
      actor.bubble = 'icon_coin';
    } else if (item.id === 'cottage') {
      actor.bubble = lvl >= 2 ? 'tile_meal' : 'icon_flower';
    } else if (item.id === 'pond') {
      actor.bubble = 'icon_flower';
    } else if (item.id === 'bridge') {
      actor.bubble = 'icon_flower';
      const left = { x: Math.max(60, item.village.x - 68), y: item.village.y + 18 };
      const right = { x: Math.min(STAGE_W - 60, item.village.x + 68), y: item.village.y + 18 };
      actor.wp = actor.x < item.village.x ? [left, right] : [right, left];
      actor.tx = actor.wp[0].x;
      actor.ty = actor.wp[0].y;
    } else if (item.collect) {
      actor.bubble = item.collect.icon;
    } else {
      actor.bubble = 'icon_coin';
    }
  }

  function chooseActorGoal(actor) {
    // Unbought items are NEVER visited! Only owned items + starter Pond.
    const owned = SHOP_ITEMS.filter(i => state.owned.includes(i.id));
    const pool = [];

    for (const item of owned) {
      const lvl = item.category === 'building' ? getBuildingLevel(item.id) : 1;
      // Level 2 & 3 buildings are visited MORE often!
      let weight = lvl === 3 ? 5 : lvl === 2 ? 3.5 : 1.6;
      if (actor.id === 'bear' && (item.id === 'windmill' || item.id === 'barn')) weight += 2.2;
      if (actor.id === 'fox' && item.id === 'market') weight += 2.5;
      if (actor.id === 'bunny' && (item.id === 'cottage' || item.id === 'bush_mixed')) weight += 2.2;
      pool.push({ item, weight });
    }
    // Add cozy meadow stroll waypoints when few buildings are owned so villagers keep walking naturally
    pool.push({ item: POND_ITEM, weight: actor.id === 'bunny' ? 2.6 : 1.0 });
    if (owned.length < 2) {
      pool.push({ item: { id: '_stroll_a', village: { x: 120, y: 590 } }, weight: 1.5 });
      pool.push({ item: { id: '_stroll_b', village: { x: 310, y: 550 } }, weight: 1.5 });
      pool.push({ item: { id: '_stroll_c', village: { x: 245, y: 765 } }, weight: 1.3 });
    }

    const totalW = pool.reduce((s, p) => s + p.weight, 0);
    let r = Math.random() * totalW;
    let chosen = pool[0].item;
    for (const p of pool) {
      r -= p.weight;
      if (r <= 0) { chosen = p.item; break; }
    }

    assignActorToItem(actor, chosen, false);

    // Level 3 perk: two characters use the building together!
    if (chosen.category === 'building' && getBuildingLevel(chosen.id) >= 3) {
      const others = state.actors.filter(a => a.id !== actor.id && a.state !== 'indoor' && a.state !== 'entering');
      if (others.length > 0 && Math.random() < 0.72) {
        const buddy = others[Math.floor(Math.random() * others.length)];
        assignActorToItem(buddy, chosen, true);
      }
    }
  }

  function updateVillageActors(dt) {
    // Update pond water ripples
    for (let i = state.ripples.length - 1; i >= 0; i--) {
      const rp = state.ripples[i];
      rp.r += dt * 26;
      rp.alpha -= dt * 0.55;
      if (rp.alpha <= 0) state.ripples.splice(i, 1);
    }

    // Update indoor chimney smoke puffs
    for (let i = state.villageSmoke.length - 1; i >= 0; i--) {
      const sm = state.villageSmoke[i];
      sm.y -= dt * 20;
      sm.x += Math.sin(state.time * 2 + sm.phase) * 8 * dt;
      sm.r += dt * 4.5;
      sm.alpha -= dt * 0.25;
      if (sm.alpha <= 0) state.villageSmoke.splice(i, 1);
    }

    const activeBuildings = {};
    const inArea2 = isArea2Unlocked() && state.villageArea === 2;

    for (const a of state.actors) {
      if (inArea2) {
        a.state = 'walk';
        a.indoorAt = null;
        if (Math.hypot(a.tx - a.x, a.ty - a.y) < 8) {
          a.tx = 110 + Math.random() * 320;
          a.ty = 655 + Math.random() * 145;
          a.bubble = Math.random() < 0.5 ? 'icon_flower' : 'icon_coin';
          a.carrying = null;
        }
        const dx = a.tx - a.x;
        const dy = a.ty - a.y;
        const d = Math.hypot(dx, dy);
        if (d > 1) {
          a.dir = dx >= 0 ? 1 : -1;
          a.x += (dx / d) * Math.min(d, a.speed * dt);
          a.y += (dy / d) * Math.min(d, a.speed * dt);
        }
        continue;
      }

      if (a.state === 'walk') {
        const dx = a.tx - a.x;
        const dy = a.ty - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 6) {
          a.x = a.tx;
          a.y = a.ty;
          if (a.wp && a.wp.length > 1) {
            a.wp.shift();
            a.tx = a.wp[0].x;
            a.ty = a.wp[0].y;
            continue;
          }
          const item = a.targetItem === 'pond' ? POND_ITEM : SHOP_ITEMS.find(i => i.id === a.targetItem);
          const lvl = item && item.category === 'building' ? getBuildingLevel(item.id) : 1;
          if (item && (item.id === 'cottage' || item.id === 'barn') && !a.buddy) {
            a.state = 'entering';
            a.indoorAt = item.id;
            a.enterProg = 0;
          } else {
            a.state = 'act';
            a.timer = lvl >= 2 ? 3.2 : 2.5;
            a.actionFx = 0;
          }
        } else {
          a.dir = dx >= 0 ? 1 : -1;
          const step = Math.min(dist, a.speed * dt);
          a.x += (dx / dist) * step;
          a.y += (dy / dist) * step;
        }
      } else if (a.state === 'entering') {
        a.enterProg += dt * 1.5;
        if (a.indoorAt) activeBuildings[a.indoorAt] = true;
        if (a.enterProg >= 1) {
          a.state = 'indoor';
          a.timer = 5 + Math.random() * 5; // Stay indoors 5–10 seconds!
          a.enterProg = 1;
        }
      } else if (a.state === 'indoor') {
        if (a.indoorAt) {
          activeBuildings[a.indoorAt] = true;
          const bItem = SHOP_ITEMS.find(i => i.id === a.indoorAt);
          if (bItem && Math.random() < dt * 2.2) {
            state.villageSmoke.push({
              x: bItem.village.x + (bItem.id === 'cottage' ? 16 : 0),
              y: bItem.village.y - bItem.village.w * 0.72,
              r: 6,
              alpha: 0.55,
              phase: Math.random() * Math.PI * 2,
            });
          }
        }
        a.timer -= dt;
        if (a.timer <= 0) {
          a.state = 'exiting';
          a.enterProg = 1;
          a.carrying = null;
        }
      } else if (a.state === 'exiting') {
        a.enterProg -= dt * 1.5;
        if (a.enterProg <= 0) {
          a.enterProg = 0;
          a.indoorAt = null;
          chooseActorGoal(a);
        }
      } else if (a.state === 'act') {
        a.timer -= dt;
        a.actionFx += dt;
        if (a.targetItem) activeBuildings[a.targetItem] = true;
        const item = a.targetItem === 'pond' ? POND_ITEM : SHOP_ITEMS.find(i => i.id === a.targetItem);
        const lvl = item && item.category === 'building' ? getBuildingLevel(item.id) : 1;

        if (a.actionFx > (lvl >= 2 ? 0.45 : 0.6)) {
          a.actionFx = 0;
          if (a.targetItem === 'pond') {
            state.ripples.push({
              x: POND_ITEM.village.x + (Math.random() - 0.5) * 64,
              y: POND_ITEM.village.y + (Math.random() - 0.5) * 24,
              r: 8,
              alpha: 0.95,
            });
          } else if (a.targetItem === 'market') {
            spawnSparkle(a.x, a.y - 68, 0.7);
            state.popups.push({ text: lvl >= 3 ? '+3🪙' : '+1🪙', x: a.x, y: a.y - 76, life: 0.85, max: 0.85 });
          } else if (lvl >= 2) {
            spawnSparkle(a.x, a.y - 60, 0.8);
          }
        }

        if (a.timer <= 0) {
          if (item && item.category === 'building' && lvl >= 3 && !a.buddy) {
            state.coins += 3;
            spawnSparkle(a.x, a.y - 54, 1.05);
            state.popups.push({ text: 'Lv.3 +3🪙!', x: a.x, y: a.y - 84, life: 1.0, max: 1.0 });
          }
          a.buddy = false;
          chooseActorGoal(a);
        }
      }

      a.x = Math.max(52, Math.min(STAGE_W - 52, a.x));
      a.y = Math.max(465, Math.min(826, a.y));
    }

    state.indoorActive = activeBuildings;

    // Gentle mutual separation between visible outdoor actors
    const minDist = 64;
    for (let i = 0; i < state.actors.length; i++) {
      for (let j = i + 1; j < state.actors.length; j++) {
        const A = state.actors[i];
        const B = state.actors[j];
        if (A.state === 'indoor' || B.state === 'indoor') continue;
        const dx = B.x - A.x;
        const dy = B.y - A.y;
        const d = Math.hypot(dx, dy);
        if (d > 0.01 && d < minDist) {
          const push = (minDist - d) * 0.32 * dt * 8;
          const nx = dx / d;
          const ny = dy / d;
          A.x = Math.max(52, Math.min(STAGE_W - 52, A.x - nx * push));
          B.x = Math.max(52, Math.min(STAGE_W - 52, B.x + nx * push));
          A.y = Math.max(465, Math.min(826, A.y - ny * push * 0.5));
          B.y = Math.max(465, Math.min(826, B.y + ny * push * 0.5));
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // 9. CANVAS BUTTON / HITBOX HELPER
  // --------------------------------------------------------------------------
  function registerHitbox(id, x, y, w, h, action) {
    // Guarantee every button's invisible tap area is at least 44x44 screen px (without changing visuals!)
    const rect = canvas && canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
    const scaleX = rect && rect.width > 0 ? rect.width / STAGE_W : 1;
    const scaleY = rect && rect.height > 0 ? rect.height / STAGE_H : 1;
    const minLogicalW = Math.min(84, 44 / Math.max(0.25, scaleX));
    const minLogicalH = Math.min(84, 44 / Math.max(0.25, scaleY));
    const ew = Math.max(w, minLogicalW);
    const eh = Math.max(h, minLogicalH);
    const ex = x - (ew - w) / 2;
    const ey = y - (eh - h) / 2;
    state.hitboxes.push({ id, x: ex, y: ey, w: ew, h: eh, vx: x, vy: y, vw: w, vh: h, action });
  }

  function drawCanvasButton(ctx, id, spriteKey, x, y, w, h, label, action, iconKey = null, fontSize = 23) {
    const pressed = state.pressId === id;
    const ox = pressed ? 2 : 0;
    const oy = pressed ? 3 : 0;
    const sw = pressed ? w * 0.96 : w;
    const sh = pressed ? h * 0.96 : h;
    const bx = x + (w - sw) / 2 + ox * 0.3;
    const by = y + (h - sh) / 2 + oy;

    drawSprite(ctx, spriteKey, bx, by, sw, sh);
    if (iconKey) {
      drawSpriteFit(ctx, iconKey, bx + sw * 0.21, by + sh * 0.48, sw * 0.22, sh * 0.56);
      drawOutlinedText(ctx, label, bx + sw * 0.62, by + sh * 0.49, fontSize, '#fff9eb', '#46210b', 'center', 4.5);
    } else if (label) {
      drawOutlinedText(ctx, label, bx + sw / 2, by + sh * 0.48, fontSize, '#fff9eb', '#46210b', 'center', 4.5);
    }
    registerHitbox(id, x, y, w, h, action);
  }

  // --------------------------------------------------------------------------
  // 10. SHARED TOP RESOURCE BAR (coins, wood, flowers, settings gear)
  // --------------------------------------------------------------------------
  function drawTopBar(ctx, showBackHome = false) {
    const tb = LAYOUT.topBar;
    // Wooden outer bar using user's bar_empty sprite (cleanly no baked-in '+' buttons!)
    drawSprite(ctx, 'bar_empty', tb.x, tb.y + 4, 444, tb.h - 8);

    const pills = [
      { key: 'coins', icon: 'icon_coin', val: state.coins, x: tb.x + 12, w: 136 },
      { key: 'wood', icon: 'icon_wood', val: state.wood, x: tb.x + 156, w: 136 },
      { key: 'flowers', icon: 'icon_flower', val: state.flowers, x: tb.x + 300, w: 134 },
    ];

    pills.forEach(p => {
      const cy = tb.y + tb.h / 2;
      // Crisp inner pill separator
      ctx.save();
      ctx.fillStyle = 'rgba(54, 24, 12, 0.55)';
      ctx.beginPath();
      ctx.roundRect(p.x, tb.y + 11, p.w, tb.h - 22, 16);
      ctx.fill();
      ctx.restore();

      // Icon on left with generous gap before number
      drawSpriteFit(ctx, p.icon, p.x + 26, cy, 38, 38);

      // Animated number cleanly on the right half (zero overlap!)
      const s = 1 + (state.topBarPop[p.key] || 0) * 0.28;
      ctx.save();
      ctx.translate(p.x + p.w * 0.64, cy + 1);
      ctx.scale(s, s);
      drawOutlinedText(ctx, String(p.val), 0, 0, 21, '#fff7e0', '#3d1c09', 'center', 4);
      ctx.restore();
    });

    // Single Settings gear button on far right
    const gearX = tb.x + 452;
    const gearY = tb.y + 3;
    const gearS = 60;
    drawCanvasButton(ctx, 'top_settings', 'btn_settings', gearX, gearY, gearS, gearS, '', () => {
      AudioFX.click();
      openSettings();
    });

    // Optional back-home button on Village screen
    if (showBackHome) {
      drawCanvasButton(ctx, 'back_home', 'btn_yellow', 18, 92, 112, 42, '← Home', () => {
        AudioFX.click();
        state.screen = 'home';
        state.modal = null;
        clearOverlayDOM();
      }, null, 18);
    }
  }

  // --------------------------------------------------------------------------
  // 11. SCREEN RENDERERS (Home, Game, Village)
  // --------------------------------------------------------------------------
  function renderHome(ctx) {
    drawCoverBackground(ctx);

    // Subtle warm golden-hour evening tint behind UI
    const grad = ctx.createLinearGradient(0, 0, 0, STAGE_H);
    grad.addColorStop(0, 'rgba(54, 24, 6, 0.14)');
    grad.addColorStop(0.55, 'rgba(255, 190, 95, 0.06)');
    grad.addColorStop(1, 'rgba(42, 18, 5, 0.34)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, STAGE_W, STAGE_H);

    // Warm glowing halos around background cottage window & bottom-left lantern
    const drawWarmGlow = (gx, gy, gr, alphaBase) => {
      const flick = 0.9 + Math.sin(state.time * 2.6 + gx * 0.05) * 0.1;
      const g = ctx.createRadialGradient(gx, gy, 2, gx, gy, gr * flick);
      g.addColorStop(0, `rgba(255, 226, 128, ${alphaBase})`);
      g.addColorStop(0.45, `rgba(255, 168, 56, ${alphaBase * 0.45})`);
      g.addColorStop(1, 'rgba(255, 140, 30, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(gx, gy, gr * flick, 0, Math.PI * 2);
      ctx.fill();
    };
    drawWarmGlow(70, 376, 68, 0.52);   // Cottage window glow
    drawWarmGlow(64, 742, 108, 0.62);  // Lantern warm evening glow

    // Rising cottage chimney smoke (behind logo & UI)
    for (const s of state.smoke) {
      ctx.save();
      ctx.fillStyle = `rgba(255, 248, 232, ${Math.max(0, s.alpha)})`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Gentle butterflies fluttering over the meadow (behind UI)
    for (const b of state.butterflies) {
      const wing = Math.abs(Math.sin(b.phase)) * 6 + 2;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.ellipse(-4, 0, wing, 4, -0.3, 0, Math.PI * 2);
      ctx.ellipse(4, 0, wing, 4, 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Falling slow leaves BEHIND all UI elements (top bar, logo, characters, buttons)
    drawLeaves(ctx);

    // Top compact bar (single settings gear lives here!)
    drawTopBar(ctx, false);

    // Logo
    const logoBob = Math.sin(state.time * 2.1) * 5;
    drawSpriteFit(ctx, 'logo', STAGE_W / 2, 224 + logoBob, 488, 250);

    // Cozy staged character group: Fox (left beside flowers), Bear (right near lantern/depth), Bunny (sitting front center!)
    const greetings = {
      fox: ['Hi friend!', "Let's bloom!", 'So cozy!'],
      bunny: ['Hey there!', 'Nice day!', 'Yay flowers!'],
      bear: ['Warm hello!', 'Ready to play?', 'Sweet breeze!'],
    };
    const stageGroup = [
      { id: 'fox',   x: 118, baseY: 476, maxW: 110, maxH: 122, breatheRate: 2.0, swayRate: 1.35, phase: 0.2 },
      { id: 'bear',  x: 422, baseY: 480, maxW: 116, maxH: 128, breatheRate: 1.65, swayRate: 1.1, phase: 1.8 },
      { id: 'bunny', x: 270, baseY: 514, maxW: 112, maxH: 124, breatheRate: 2.35, swayRate: 1.55, phase: 3.1 },
    ];

    for (const v of stageGroup) {
      const idleMatch = state.homeIdle.actor === v.id ? state.homeIdle.kind : null;
      const isHappy = state.villagerHop[v.id] > 0.08 || idleMatch === 'hop' || idleMatch === 'heart' || state.homeGreeting.actor === v.id;
      const key = isHappy ? `${v.id}_happy` : `${v.id}_idle`;

      const hopY = state.villagerHop[v.id] * 26;
      const breathe = Math.sin(state.time * v.breatheRate + v.phase);
      const sx = 1 - breathe * 0.018;
      const sy = 1 + breathe * 0.028;
      const waveTilt = idleMatch === 'wave' ? Math.sin(state.time * 12) * 0.14 : Math.sin(state.time * v.swayRate + v.phase) * 0.032;

      // Soft ground shadow anchored to grass (shrinks slightly during hop)
      const shadowScale = Math.max(0.62, 1 - hopY / 70);
      ctx.save();
      ctx.fillStyle = 'rgba(42, 22, 8, 0.28)';
      ctx.beginPath();
      ctx.ellipse(v.x, v.baseY - 4, 34 * shadowScale, 9 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(v.x, v.baseY - hopY);
      ctx.rotate(waveTilt);
      ctx.scale(sx, sy);
      const localBox = drawSpriteFit(ctx, key, 0, 0, v.maxW, v.maxH, 'bottom');
      ctx.restore();

      const box = {
        x: v.x - localBox.w / 2,
        y: v.baseY - hopY - localBox.h,
        w: localBox.w,
        h: localBox.h,
      };

      // Autonomous heart bubble
      if (idleMatch === 'heart' && state.homeGreeting.actor !== v.id) {
        const bx = v.x;
        const by = box.y - 20 + Math.sin(state.time * 5) * 3;
        ctx.save();
        ctx.fillStyle = '#fff8ec';
        ctx.strokeStyle = '#753914';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(bx, by, 17, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ef5566';
        ctx.font = 'bold 18px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('♥', bx, by + 1);
        ctx.restore();
      }

      // Greeting speech bubble after tap
      if (state.homeGreeting.actor === v.id) {
        const bx = v.x;
        const by = box.y - 26;
        const txt = state.homeGreeting.text;
        ctx.save();
        ctx.font = '900 13px "Trebuchet MS", system-ui, sans-serif';
        const tw = Math.max(76, ctx.measureText(txt).width + 20);
        ctx.fillStyle = '#fff8e8';
        ctx.strokeStyle = '#6d3512';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(bx - tw / 2, by - 14, tw, 28, 14);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#47220c';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, bx, by + 0.5);
        ctx.restore();
      }

      registerHitbox('home_char_' + v.id, box.x - 4, box.y - 4, box.w + 8, box.h + 8, () => {
        state.villagerHop[v.id] = 1;
        AudioFX.greet();
        spawnSparkle(v.x, box.y + box.h * 0.35, 1.0);
        const lines = greetings[v.id];
        state.homeGreeting = {
          actor: v.id,
          text: lines[Math.floor(Math.random() * lines.length)],
          timer: 1.9,
        };
      });
    }

    // Play sparkles on Home character taps
    for (const sp of state.sparkles) {
      const p = sp.life / sp.max;
      ctx.save();
      ctx.globalAlpha = p;
      drawSpriteFit(ctx, sp.key, sp.x, sp.y, sp.size, sp.size);
      ctx.restore();
    }

    // Daily Gift button on Home (existing icon_gift asset + "!" badge when ready)
    const giftReady = canClaimDailyGift();
    const gx = 16;
    const gy = 92;
    const gs = 68;
    const gPressed = state.pressId === 'home_daily_gift';
    const gBounce = giftReady && !gPressed ? Math.sin(state.time * 4.2) * 3 : 0;
    const gScale = gPressed ? 0.94 : giftReady ? 1 + Math.sin(state.time * 3.4) * 0.04 : 1;
    ctx.save();
    ctx.translate(gx + gs / 2, gy + gs / 2 + gBounce);
    ctx.scale(gScale, gScale);
    ctx.fillStyle = 'rgba(255, 244, 214, 0.94)';
    ctx.strokeStyle = '#6b3b19';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(-gs / 2, -gs / 2, gs, gs, 18);
    ctx.fill();
    ctx.stroke();
    drawSpriteFit(ctx, 'icon_gift', 0, -2, 50, 48);
    if (giftReady) {
      ctx.fillStyle = '#e03131';
      ctx.strokeStyle = '#fff9eb';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(gs / 2 - 4, -gs / 2 + 4, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fff9eb';
      ctx.font = '900 18px "Trebuchet MS", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', gs / 2 - 4, -gs / 2 + 5);
    }
    ctx.restore();
    registerHitbox('home_daily_gift', gx, gy, gs, gs, () => {
      AudioFX.click();
      openDailyGiftModal();
    });

    // Gently pulsing Play button!
    const playPulse = 1 + Math.sin(state.time * 2.8) * 0.028;
    const pw = 408 * playPulse;
    const ph = 92 * playPulse;
    drawCanvasButton(ctx, 'home_play', 'btn_yellow', STAGE_W / 2 - pw / 2, 582 - ph / 2, pw, ph, 'Play', () => {
      AudioFX.click();
      startClassicGame(false);
    }, 'btn_play_icon', 34);

    const dailyDone = Boolean(state.dailyCompleted[state.dailyKey]);
    drawCanvasButton(
      ctx, 'home_daily', 'btn_green', 66, 646, 408, 86,
      dailyDone ? 'Daily Done ✓' : 'Daily Puzzle',
      () => {
        AudioFX.click();
        startDailyGame();
      },
      'btn_calendar', 26
    );

    // Secondary row with crisp asset icons: Village | Shop | Collection
    const drawIconCardBtn = (id, x, y, w, h, iconKey, label, action) => {
      const pressed = state.pressId === id;
      const sw = pressed ? w * 0.96 : w;
      const sh = pressed ? h * 0.96 : h;
      const bx = x + (w - sw) / 2;
      const by = y + (h - sh) / 2 + (pressed ? 3 : 0);
      drawSprite(ctx, 'btn_yellow', bx, by, sw, sh);
      drawSpriteFit(ctx, iconKey, bx + sw / 2, by + sh * 0.36, 58, 52);
      drawOutlinedText(ctx, label, bx + sw / 2, by + sh * 0.77, 17, '#fff9eb', '#46210b', 'center', 4);
      registerHitbox(id, x, y, w, h, action);
    };

    drawIconCardBtn('home_village', 34, 756, 148, 108, 'b_cottage', 'Village', () => {
      AudioFX.click();
      state.screen = 'village';
      clearOverlayDOM();
    });

    drawIconCardBtn('home_shop', 196, 756, 148, 108, 'b_market', 'Shop', () => {
      AudioFX.click();
      openShop();
    });

    drawIconCardBtn('home_collection', 358, 756, 148, 108, 'icon_gift', 'Collection', () => {
      AudioFX.click();
      openCollection();
    });

    drawOutlinedText(ctx, `Level ${state.level}  •  Best ${state.bestScore}`, STAGE_W / 2, 908, 16, '#fff4d4', '#3d1c09', 'center', 3.5);
  }

  function renderGame(ctx) {
    drawCoverBackground(ctx);

    // Slight warm dim behind puzzle UI for crisp contrast
    ctx.fillStyle = 'rgba(32, 16, 4, 0.24)';
    ctx.fillRect(0, 0, STAGE_W, STAGE_H);

    // Falling leaves strictly BEHIND all UI
    drawLeaves(ctx);
    drawTopBar(ctx, false);

    // Bigger, easy-to-tap Home button + mode label
    drawCanvasButton(ctx, 'game_home', 'btn_yellow', 18, 84, 112, 42, '← Home', () => {
      AudioFX.click();
      state.screen = 'home';
      state.modal = null;
      clearOverlayDOM();
      saveNow();
    }, null, 18);

    const modeBadge = state.mode === 'daily' ? `DAILY • ${state.dailyKey}` : state.mode === 'hard' ? `SNOWY HARD • LV ${state.level}` : `LEVEL ${state.level}`;
    drawOutlinedText(ctx, `${modeBadge}  •  SCORE ${state.score}`, 328, 105, 16, '#fff7e0', '#3d1c09', 'center', 3.5);

    // Villager request banner (using ui.png quest_banner + progress bars!)
    const bn = { x: 26, y: 132, w: 488, h: 100 };
    drawSprite(ctx, 'quest_banner', bn.x, bn.y, bn.w, bn.h);

    if (state.quest) {
      const vDef = VILLAGERS[state.quest.villager] || VILLAGERS.fox;
      const vHop = state.villagerHop[state.quest.villager] * 10;
      const vKey = state.quest.completed || state.villagerHop[state.quest.villager] > 0.2 ? vDef.happy : vDef.idle;
      // Seamlessly cover the banner's entire inner area so NO baked-in fox/gift pixels ever peek out
      ctx.save();
      ctx.fillStyle = '#fdce8e';
      ctx.beginPath();
      ctx.roundRect(bn.x + 10, bn.y + 8, bn.w - 20, bn.h - 16, 16);
      ctx.fill();
      ctx.fillStyle = '#fef1d5';
      ctx.beginPath();
      ctx.roundRect(bn.x + 126, bn.y + 12, 244, 34, 12);
      ctx.fill();
      ctx.restore();
      drawSpriteFit(ctx, vKey, bn.x + 68, bn.y + bn.h * 0.52 - vHop, 84, 84);

      // Quest text
      drawOutlinedText(ctx, state.quest.label, bn.x + 250, bn.y + 28, 18, '#4e260e', 'rgba(255,248,225,0.9)', 'center', 3);

      // Progress bar: tightly cropped bar_empty + 3-slice green-only bar_fill (rounded ends, zero stretching!)
      const pbx = bn.x + 128;
      const pby = bn.y + 50;
      const pbw = 240;
      const pbh = 28;
      drawSprite(ctx, 'bar_empty', pbx, pby, pbw, pbh);

      const targetFrac = Math.max(0, Math.min(1, state.quest.current / Math.max(1, state.quest.target)));
      // Smoothly animate fill width toward targetFrac (snap immediately if resetting lower)
      if (state.questDisplayFrac > targetFrac + 0.01) {
        state.questDisplayFrac = targetFrac;
      } else {
        const diff = targetFrac - state.questDisplayFrac;
        state.questDisplayFrac += diff * Math.min(1, 0.14);
        if (Math.abs(targetFrac - state.questDisplayFrac) < 0.004) {
          state.questDisplayFrac = targetFrac;
        }
      }

      // Measure visible INNER track inside bar_empty's dark border (356x37 with ~4px outline)
      const padX = pbw * (4 / 356);
      const padY = pbh * (4 / 37);
      const innerX = pbx + padX;
      const innerY = pby + padY;
      const innerW = pbw - padX * 2;
      const innerH = pbh - padY * 2;
      const fillW = innerW * Math.max(0, Math.min(1, state.questDisplayFrac));

      if (fillW >= 2) {
        const bf = SPRITES.bar_fill; // [ui, 50, 612, 217, 28] — green-only region
        const img = images[bf[0]];
        if (img && img.complete && img.naturalWidth > 0) {
          const capSrcW = 14;
          const midSrcW = bf[3] - capSrcW * 2; // 189
          const capDrawW = Math.min(innerH * (capSrcW / bf[4]), fillW / 2);
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          // Clip cleanly to rounded inner pill so small values (e.g. 1/16) stay perfectly rounded
          ctx.beginPath();
          ctx.roundRect(innerX, innerY, fillW, innerH, innerH / 2);
          ctx.clip();

          // Left rounded cap (un-stretched)
          ctx.drawImage(img, bf[1], bf[2], capSrcW, bf[4], innerX, innerY, capDrawW, innerH);
          // Middle stretchable strip
          if (fillW > capDrawW * 2) {
            ctx.drawImage(img, bf[1] + capSrcW, bf[2], midSrcW, bf[4], innerX + capDrawW, innerY, fillW - capDrawW * 2, innerH);
          }
          // Right rounded cap (un-stretched)
          ctx.drawImage(img, bf[1] + capSrcW + midSrcW, bf[2], capSrcW, bf[4], innerX + fillW - capDrawW, innerY, capDrawW, innerH);
          ctx.restore();
        }
      }
      drawOutlinedText(ctx, `${state.quest.current} / ${state.quest.target}`, pbx + pbw / 2, pby + pbh / 2 + 1, 15, '#fff8e8', '#3c1e0c', 'center', 3);

      // Target resource icon
      drawSpriteFit(ctx, TILE_META[state.quest.tileType].icon, bn.x + 426, bn.y + 50, 58, 58);
    }

    // 8x8 Wooden Board (with subtle screen shake on line clear!)
    const sx = state.boardShake > 0 ? (Math.random() - 0.5) * state.boardShake : 0;
    const sy = state.boardShake > 0 ? (Math.random() - 0.5) * state.boardShake : 0;
    ctx.save();
    ctx.translate(sx, sy);

    drawSprite(ctx, 'board_frame', LAYOUT.boardX, LAYOUT.boardY, LAYOUT.boardW, LAYOUT.boardH);

    // Draw placed tiles
    for (let r = 0; r < GRID_N; r++) {
      for (let c = 0; c < GRID_N; c++) {
        const cell = state.board[r][c];
        if (!cell) continue;
        const tx = LAYOUT.gridX + c * LAYOUT.cellW;
        const ty = LAYOUT.gridY + r * LAYOUT.cellH;
        drawSprite(ctx, TILE_META[cell].sprite, tx + 1, ty + 1, LAYOUT.cellW - 2, LAYOUT.cellH - 2);
      }
    }

    // Placement preview & line-clear highlight when dragging
    if (state.drag && state.drag.preview) {
      const { row, col, valid, clearRows, clearCols } = state.drag.preview;
      if (valid) {
        // Highlight rows & columns that WILL clear!
        if (clearRows.length > 0 || clearCols.length > 0) {
          const pulse = 0.28 + Math.sin(state.time * 12) * 0.12;
          ctx.fillStyle = `rgba(255, 224, 90, ${pulse})`;
          clearRows.forEach(r => {
            ctx.fillRect(LAYOUT.gridX, LAYOUT.gridY + r * LAYOUT.cellH, LAYOUT.gridW, LAYOUT.cellH);
          });
          clearCols.forEach(c => {
            ctx.fillRect(LAYOUT.gridX + c * LAYOUT.cellW, LAYOUT.gridY, LAYOUT.cellW, LAYOUT.gridH);
          });
        }
        // Ghost tiles for exact placement preview
        ctx.save();
        ctx.globalAlpha = 0.58;
        for (const [dc, dr] of state.drag.block.shape) {
          const tx = LAYOUT.gridX + (col + dc) * LAYOUT.cellW;
          const ty = LAYOUT.gridY + (row + dr) * LAYOUT.cellH;
          drawSprite(ctx, TILE_META[state.drag.block.type].sprite, tx + 1, ty + 1, LAYOUT.cellW - 2, LAYOUT.cellH - 2);
        }
        ctx.restore();
      }
    }
    ctx.restore();

    // 3-slot wooden tray panel (+ Barn HOLD slot beside it when Barn is owned!)
    const tm = getTrayMetrics();
    drawSprite(ctx, 'tray_panel', tm.trayX, tm.trayY, tm.trayW, tm.trayH);

    // Draw tray blocks (skip the currently dragged one)
    for (let i = 0; i < 3; i++) {
      const block = state.tray[i];
      if (!block) continue;
      if (state.drag && !state.drag.fromHold && state.drag.slotIdx === i) continue;
      const slot = tm.slots[i];
      drawTrayBlock(ctx, block, slot);
      registerHitbox('tray_' + i, slot.x - 6, slot.y - 6, slot.w + 12, slot.h + 12, null);
    }

    // Barn "HOLD" slot
    if (tm.hasBarn) {
      const hs = tm.holdSlot;
      ctx.save();
      ctx.fillStyle = '#7d4019';
      ctx.strokeStyle = '#4b2410';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.roundRect(hs.x, hs.y, hs.w, hs.h, 16);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#f6dfb2';
      ctx.strokeStyle = '#b97837';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(hs.x + 8, hs.y + 26, hs.w - 16, hs.h - 36, 12);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      const holdHighlight = state.drag && !state.drag.fromHold &&
        state.drag.x >= hs.x - 10 && state.drag.x <= hs.x + hs.w + 10 &&
        state.drag.y >= hs.y - 10 && state.drag.y <= hs.y + hs.h + 10;
      if (holdHighlight) {
        ctx.save();
        ctx.strokeStyle = '#ffe05a';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.roundRect(hs.x + 4, hs.y + 4, hs.w - 8, hs.h - 8, 14);
        ctx.stroke();
        ctx.restore();
      }

      drawOutlinedText(ctx, 'HOLD', hs.x + hs.w / 2, hs.y + 15, 13, '#ffe7a6', '#3d1c09', 'center', 3);
      if (state.heldBlock && !(state.drag && state.drag.fromHold)) {
        drawTrayBlock(ctx, state.heldBlock, { x: hs.x + 8, y: hs.y + 26, w: hs.w - 16, h: hs.h - 36 });
      } else if (!state.heldBlock) {
        drawSpriteFit(ctx, 'b_barn', hs.x + hs.w / 2, hs.y + hs.h * 0.57, 50, 44);
      }
    }

    // Sparkles on board clears
    for (const sp of state.sparkles) {
      const p = sp.life / sp.max;
      ctx.save();
      ctx.globalAlpha = p;
      const sz = sp.size * (0.7 + (1 - p) * 0.55);
      drawSpriteFit(ctx, sp.key, sp.x, sp.y, sz, sz);
      ctx.restore();
    }

    // Bottom quick buttons centered cleanly with extra small-screen bottom clearance
    if (state.mode === 'daily') {
      drawCanvasButton(ctx, 'game_village', 'btn_yellow', 64, 882, 194, 52, 'Village', () => {
        AudioFX.click();
        state.screen = 'village';
        clearOverlayDOM();
        saveNow();
      }, null, 20);
      drawCanvasButton(ctx, 'game_shop', 'btn_yellow', 282, 882, 194, 52, 'Shop', () => {
        AudioFX.click();
        openShop();
      }, null, 20);
    } else {
      drawCanvasButton(ctx, 'game_village', 'btn_yellow', 18, 882, 134, 52, 'Village', () => {
        AudioFX.click();
        state.screen = 'village';
        clearOverlayDOM();
        saveNow();
      }, null, 24);
      drawCanvasButton(ctx, 'game_shop', 'btn_yellow', 162, 882, 126, 52, 'Shop', () => {
        AudioFX.click();
        openShop();
      }, null, 24);
      drawCanvasButton(ctx, 'game_retry', 'btn_green', 298, 882, 224, 52, 'New Board', () => {
        AudioFX.click();
        startClassicGame(true);
      }, 'btn_retry_icon', 24);
    }

    // Currently dragged block (lifted slightly above finger/pointer with full grid scale!)
    if (state.drag) {
      const { block, x, y } = state.drag;
      const tileSize = LAYOUT.cellW * 1.04;
      const totalW = block.cols * tileSize;
      const totalH = block.rows * tileSize;
      const startX = x - totalW / 2;
      const startY = y - totalH / 2;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.38)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 8;
      for (const [dc, dr] of block.shape) {
        drawSprite(ctx, TILE_META[block.type].sprite, startX + dc * tileSize, startY + dr * tileSize, tileSize - 1, tileSize - 1);
      }
      ctx.restore();
    }

    // Flying resources to top bar
    for (const f of state.flyers) {
      drawSpriteFit(ctx, f.icon, f.x, f.y, 38, 38);
    }

    // Floating score/combo text
    for (const p of state.popups) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life / p.max);
      drawOutlinedText(ctx, p.text, p.x, p.y, 24, '#ffe97a', '#3d1b08', 'center', 5);
      ctx.restore();
    }
  }

  function drawTrayBlock(ctx, block, slot) {
    const pad = 5;
    const maxCellW = (slot.w - pad * 2) / Math.max(block.cols, 1);
    const maxCellH = (slot.h - pad * 2) / Math.max(block.rows, 1);
    const cell = Math.min(42, maxCellW, maxCellH);
    const totalW = block.cols * cell;
    const totalH = block.rows * cell;
    const ox = slot.x + (slot.w - totalW) / 2;
    const oy = slot.y + (slot.h - totalH) / 2;
    for (const [dc, dr] of block.shape) {
      drawSprite(ctx, TILE_META[block.type].sprite, ox + dc * cell, oy + dr * cell, cell - 1, cell - 1);
    }
  }

  // Draw a single owned building/decor with sharp visible Lv.1 / Lv.2 / Lv.3 upgrades (NO duplicate windmill blades!)
  function drawVillageItem(ctx, item) {
    const anim = state.popInAnims[item.id] || 0;
    const lvl = item.category === 'building' ? getBuildingLevel(item.id) : 1;
    // Visible progressive size scaling per level: Lv.1 = 1.00x, Lv.2 = 1.08x, Lv.3 = 1.16x
    const lvlScale = item.category === 'building' ? (lvl === 3 ? 1.16 : lvl === 2 ? 1.08 : 1.0) : 1.0;
    let bounce = 1;
    if (anim > 0) {
      const p = 1 - anim;
      bounce = p < 0.65 ? (p / 0.65) * 1.18 : 1.18 - ((p - 0.65) / 0.35) * 0.18;
    }
    const scale = lvlScale * bounce;
    const occupied = Boolean(state.indoorActive && state.indoorActive[item.id]);

    ctx.save();
    ctx.translate(item.village.x, item.village.y);
    ctx.scale(scale, scale);

    // Level 2+ yard extras: fence behind/beside + flower patches + glowing lantern!
    if (item.category === 'building' && lvl >= 2) {
      drawSpriteFit(ctx, 'fence', -item.village.w * 0.42, 4, 54, 30, 'bottom');
      drawSpriteFit(ctx, 'bush_mixed', -item.village.w * 0.44, 6, 38, 28, 'bottom');
      drawSpriteFit(ctx, 'bush_pink', item.village.w * 0.44, 6, 36, 26, 'bottom');
      drawSpriteFit(ctx, 'lantern', item.village.w * 0.48, 8, 30, 42, 'bottom');
    }

    // Warm window glow for Lv.3 buildings OR when a character is indoors (Cottage/Barn)
    if ((item.category === 'building' && lvl >= 3) || (occupied && (item.id === 'cottage' || item.id === 'barn'))) {
      const pulse = 0.88 + Math.sin(state.time * 3 + item.village.x * 0.05) * 0.12;
      const g = ctx.createRadialGradient(0, -item.village.w * 0.32, 6, 0, -item.village.w * 0.32, item.village.w * 0.62 * pulse);
      g.addColorStop(0, 'rgba(255, 228, 125, 0.58)');
      g.addColorStop(1, 'rgba(255, 160, 40, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, -item.village.w * 0.32, item.village.w * 0.62 * pulse, 0, Math.PI * 2);
      ctx.fill();
    }

    // Single sharp windmill sprite (NO duplicate drawn blades!) with subtle breeze tilt on windmill only
    let boxLocal;
    if (item.id === 'windmill') {
      const sway = Math.sin(state.time * (occupied ? 5.2 : 2.1)) * 0.014;
      ctx.save();
      ctx.rotate(sway);
      boxLocal = drawSpriteFit(ctx, item.sprite, 0, 0, item.village.w, item.village.w * 1.15, 'bottom');
      ctx.restore();
    } else {
      boxLocal = drawSpriteFit(ctx, item.sprite, 0, 0, item.village.w, item.village.w * 1.15, 'bottom');
    }

    // Level 3 twinkling sparkles right around the building!
    if (item.category === 'building' && lvl >= 3) {
      const spA = 0.45 + 0.55 * Math.abs(Math.sin(state.time * 3.2 + item.village.x));
      ctx.save();
      ctx.globalAlpha = spA;
      drawSpriteFit(ctx, 'sparkle_a', -item.village.w * 0.36, -item.village.w * 0.62, 26, 26);
      drawSpriteFit(ctx, 'sparkle_b', item.village.w * 0.34, -item.village.w * 0.52, 22, 22);
      ctx.restore();
    }
    ctx.restore();

    const box = {
      x: item.village.x + boxLocal.x * scale,
      y: item.village.y + boxLocal.y * scale,
      w: boxLocal.w * scale,
      h: boxLocal.h * scale,
    };

    if (item.category === 'building') {
      if (item.id === 'windmill' && getWindmillRemainingMs() === 0) {
        const bob = Math.sin(state.time * 5) * 5;
        drawSpriteFit(ctx, 'icon_coin', item.village.x, box.y - 10 + bob, 36, 36);
      }
    } else if (item.collect && getItemRemainingMs(item.id) === 0) {
      const bob = Math.sin(state.time * 5 + item.village.x * 0.02) * 5;
      drawSpriteFit(ctx, item.collect.icon, item.village.x, box.y - 8 + bob, 32, 32);
    }

    registerHitbox('village_b_' + item.id, box.x, box.y, box.w, box.h, () => {
      AudioFX.click();
      openBuildingModal(item.id);
    });
  }

  // Draw crisp pill level badges ABOVE all characters so they stay 100% readable!
  function drawVillageLevelBadges(ctx, items) {
    for (const item of items) {
      if (item.category !== 'building') continue;
      const lvl = getBuildingLevel(item.id);
      const text = lvl >= 3 ? `Lv.3 ★` : `Lv.${lvl}`;
      const bx = item.village.x;
      const by = item.village.y + 10;
      const pw = lvl >= 3 ? 62 : 44;
      const ph = 20;
      ctx.save();
      ctx.fillStyle = lvl >= 3 ? '#6b3b09' : '#3d1c09';
      ctx.strokeStyle = lvl >= 3 ? '#ffd84d' : '#f2c472';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(bx - pw / 2, by - ph / 2, pw, ph, 10);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      drawOutlinedText(ctx, text, bx, by + 0.5, 12, lvl >= 3 ? '#ffe875' : '#fff5d8', '#2b1206', 'center', 2.5);
    }
  }

  function drawVillageActor(ctx, actor) {
    if (actor.state === 'indoor') return;
    const def = VILLAGERS[actor.id];
    const isMoving = actor.state === 'walk';
    const walkBounce = isMoving ? Math.abs(Math.sin(state.time * 10 + actor.x * 0.03)) * 8 : Math.abs(Math.sin(state.time * 2.8 + actor.x * 0.05)) * 3;
    const walkTilt = isMoving ? Math.sin(state.time * 10 + actor.x * 0.03) * 0.08 : 0;
    const hop = walkBounce + state.villagerHop[actor.id] * 28;
    const key = state.villagerHop[actor.id] > 0.1 || actor.state === 'act' ? def.happy : def.idle;

    // Shrink & fade smoothly when entering/exiting Cottage or Barn doors!
    let doorScale = 1;
    let alpha = 1;
    if (actor.state === 'entering' || actor.state === 'exiting') {
      doorScale = 1 - actor.enterProg * 0.45;
      alpha = Math.max(0, 1 - actor.enterProg);
    }

    // Soft ground shadow
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(42, 22, 8, 0.25)';
    ctx.beginPath();
    ctx.ellipse(actor.x, actor.y - 2, 24 * doorScale, 7 * doorScale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(actor.x, actor.y - hop);
    ctx.rotate(walkTilt);
    ctx.scale(actor.dir * doorScale, doorScale);
    const localBox = drawSpriteFit(ctx, key, 0, 0, 74, 86, 'bottom');
    ctx.restore();

    const box = {
      x: actor.x - (localBox.w * doorScale) / 2,
      y: actor.y - hop - localBox.h * doorScale,
      w: localBox.w * doorScale,
      h: localBox.h * doorScale,
    };

    // Carried item (Bear delivers wood/grain to Windmill & Barn!)
    if (actor.carrying && alpha > 0.4) {
      drawSpriteFit(ctx, actor.carrying, actor.x + actor.dir * 26, actor.y - hop - 28, 30, 30);
    }

    // Action bubble while performing a building action
    if (actor.state === 'act' && actor.bubble && alpha > 0.5) {
      const bx = actor.x;
      const by = box.y - 22 + Math.sin(state.time * 4 + actor.x) * 2.5;
      ctx.save();
      ctx.fillStyle = '#fff8e8';
      ctx.strokeStyle = '#6e3a16';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(bx, by, 17, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      drawSpriteFit(ctx, actor.bubble, bx, by, 22, 22);
    }

    registerHitbox('village_char_' + actor.id, box.x - 6, box.y - 6, box.w + 12, box.h + 12, () => {
      state.villagerHop[actor.id] = 1;
      spawnSparkle(actor.x, box.y + box.h * 0.4, 0.9);
      AudioFX.coin();
      if (actor.id === 'fox' && state.owned.includes('market') && actor.targetItem === 'market') {
        openBuildingModal('market');
      } else {
        openVillagerCard(actor.id);
      }
    });
  }

  function enterPlacementMode(id, isNew = false, cost = 0, fromUid = null) {
    const fp = ITEM_FOOTPRINTS[id] || { w: 1, h: 1 };
    const c = worldToTile(state.cam.x, state.cam.y);
    let tx = c.tx - Math.floor(fp.w / 2);
    let ty = c.ty - Math.floor(fp.h / 2);
    if (fromUid !== null) {
      const existing = ensureWorld().placed.find(p => p.uid === fromUid);
      if (existing) { tx = existing.tx; ty = existing.ty; }
    }
    state.placing = { id, isNew, cost, fromUid, tx, ty, w: fp.w, h: fp.h };
    state.selectedUid = null;
    state.screen = 'village';
    state.villageArea = 1;
    state.modal = null;
    clearOverlayDOM();
  }

  function confirmPlacement() {
    const pl = state.placing;
    if (!pl) return;
    const valid = canPlaceWorldItem(pl.id, pl.tx, pl.ty, pl.fromUid);
    if (!valid) {
      AudioFX.invalid();
      showToast('Blocked! Pick a green spot.');
      return;
    }
    const w = ensureWorld();
    if (pl.isNew) {
      if (state.coins < pl.cost) {
        AudioFX.invalid();
        showToast(`Not enough coins! Need ${pl.cost - state.coins} more.`);
        return;
      }
      state.coins -= pl.cost;
      if (!state.owned.includes(pl.id)) state.owned.push(pl.id);
      const itemMeta = SHOP_ITEMS.find(i => i.id === pl.id);
      if (itemMeta && itemMeta.category === 'building' && !state.buildingLevels[pl.id]) {
        state.buildingLevels[pl.id] = 1;
      }
      w.placed.push({
        uid: w.nextUid++, id: pl.id, tx: pl.tx, ty: pl.ty, w: pl.w, h: pl.h,
        level: 1,
        lastCollect: 0,
      });
      state.popInAnims[pl.id] = 1;
      AudioFX.buy();
      showToast(`${itemMeta ? itemMeta.name : pl.id} placed!`);
    } else if (pl.fromUid !== null) {
      const existing = w.placed.find(p => p.uid === pl.fromUid);
      if (existing) { existing.tx = pl.tx; existing.ty = pl.ty; }
      AudioFX.snap();
      showToast('Moved!');
    } else {
      // Placed from Storage (free! Preserves per-copy level & timer!)
      const idx = w.stored.findIndex(s => (typeof s === 'string' ? s === pl.id : s.id === pl.id));
      let savedInst = null;
      if (idx >= 0) {
        const entry = w.stored.splice(idx, 1)[0];
        if (typeof entry === 'object') savedInst = entry;
      }
      w.placed.push({
        uid: w.nextUid++, id: pl.id, tx: pl.tx, ty: pl.ty, w: pl.w, h: pl.h,
        level: savedInst && typeof savedInst.level === 'number' ? savedInst.level : 1,
        lastCollect: savedInst && typeof savedInst.lastCollect === 'number' ? savedInst.lastCollect : 0,
      });
      state.popInAnims[pl.id] = 1;
      AudioFX.snap();
      showToast('Placed from storage!');
    }
    state.placing = null;
    saveNow();
  }

  function cancelPlacement() {
    state.placing = null;
    AudioFX.click();
    showToast('Cancelled — nothing charged!');
  }

  function openStoredModal() {
    const w = ensureWorld();
    state.modal = 'stored';
    const { scroll } = makePopupShell(`Storage (${w.stored.length})`, () => {
      state.modal = null;
      clearOverlayDOM();
    });
    if (w.stored.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'settings-row';
      empty.innerHTML = `<div><div class="s-label">Storage is empty</div><div class="s-sub">In Edit mode, tap a placed item and click Store to save it here.</div></div>`;
      scroll.appendChild(empty);
      return;
    }
    w.stored.forEach(entry => {
      const id = typeof entry === 'string' ? entry : entry.id;
      const lvl = typeof entry === 'object' && entry.level ? entry.level : 1;
      const item = SHOP_ITEMS.find(i => i.id === id);
      if (!item) return;
      const card = document.createElement('div');
      card.className = 'item-card';
      const thumb = document.createElement('div');
      thumb.className = 'item-thumb';
      thumb.appendChild(createSpriteCanvas(item.sprite, 54));
      const info = document.createElement('div');
      info.className = 'item-info';
      info.innerHTML = `<div class="item-name">${item.name}${item.category === 'building' ? ` (Lv.${lvl})` : ''}</div><div class="item-desc">Free to place back on the map.</div>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'item-action-btn';
      btn.textContent = 'Place';
      btn.addEventListener('click', () => {
        AudioFX.click();
        enterPlacementMode(id, false, 0, null);
      });
      card.append(thumb, info, btn);
      scroll.appendChild(card);
    });
  }

  function unlockLandPlot(plotKey) {
    const plot = LAND_PLOTS[plotKey];
    const w = ensureWorld();
    if (!plot || w.unlockedPlots.includes(plotKey)) return;
    if (state.coins < plot.coins || state.wood < plot.wood) {
      AudioFX.invalid();
      const missing = [];
      if (state.coins < plot.coins) missing.push(`${plot.coins - state.coins} coins`);
      if (state.wood < plot.wood) missing.push(`${plot.wood - state.wood} wood`);
      showToast(`Need ${missing.join(' & ')} to unlock ${plot.label}!`);
      return;
    }
    state.coins -= plot.coins;
    state.wood -= plot.wood;
    w.unlockedPlots.push(plotKey);
    AudioFX.levelWin();
    saveNow();
    showToast(`${plot.label} unlocked!`);
  }

  // BFS-powered world actors inside the 40x40 map!
  function ensureWorldActors() {
    if (!state.worldActors) {
      state.worldActors = [
        { id: 'fox',   wx: 18 * TILE_PX + 24, wy: 18 * TILE_PX + 24, path: [], dir: 1,  speed: 68, pause: 0.4, bubble: 'icon_coin', targetId: null },
        { id: 'bunny', wx: 19 * TILE_PX + 24, wy: 20 * TILE_PX + 24, path: [], dir: -1, speed: 62, pause: 0.8, bubble: 'icon_flower', targetId: null },
        { id: 'bear',  wx: 16 * TILE_PX + 24, wy: 19 * TILE_PX + 24, path: [], dir: 1,  speed: 52, pause: 0.6, bubble: 'icon_wood', targetId: null },
      ];
    }
    return state.worldActors;
  }

  function updateWorldActors(dt) {
    const w = ensureWorld();
    const actors = ensureWorldActors();
    const worldActive = {};
    if (!state.worldSmoke) state.worldSmoke = [];
    for (let i = state.worldSmoke.length - 1; i >= 0; i--) {
      const sm = state.worldSmoke[i];
      sm.y -= dt * 22;
      sm.x += Math.sin(state.time * 2 + sm.ph) * 6 * dt;
      sm.r += dt * 4;
      sm.alpha -= dt * 0.28;
      if (sm.alpha <= 0) state.worldSmoke.splice(i, 1);
    }

    for (const a of actors) {
      if (a.state === 'entering') {
        a.enterProg = (a.enterProg || 0) + dt * 1.5;
        if (a.indoorUid !== null) worldActive[a.indoorUid] = true;
        if (a.enterProg >= 1) {
          a.state = 'indoor';
          a.timer = 5 + Math.random() * 5;
          a.enterProg = 1;
        }
        continue;
      }
      if (a.state === 'indoor') {
        if (a.indoorUid !== null) {
          worldActive[a.indoorUid] = true;
          const bInst = w.placed.find(p => p.uid === a.indoorUid);
          if (bInst && Math.random() < dt * 2.2) {
            state.worldSmoke.push({
              x: (bInst.tx + bInst.w * 0.62) * TILE_PX,
              y: (bInst.ty - 0.1) * TILE_PX,
              r: 5,
              alpha: 0.65,
              ph: Math.random() * 6.28,
            });
          }
        }
        a.timer -= dt;
        if (a.timer <= 0) { a.state = 'exiting'; a.enterProg = 1; a.carrying = null; }
        continue;
      }
      if (a.state === 'exiting') {
        a.enterProg -= dt * 1.5;
        if (a.enterProg <= 0) {
          a.enterProg = 0;
          a.indoorUid = null;
          a.state = 'walk';
          a.pause = 0.2;
        }
        continue;
      }

      if (a.pause > 0) {
        a.pause -= dt;
        if (a.targetUid !== null) worldActive[a.targetUid] = true;
        a.fxTimer = (a.fxTimer || 0) + dt;
        if (a.targetId === 'market' && a.fxTimer > 1.2) {
          a.fxTimer = 0;
          spawnSparkle(a.wx, a.wy - 52, 0.7);
        }
        if (a.pause <= 0) {
          const cur = worldToTile(a.wx, a.wy);
          let goal = null;
          if (w.placed.length > 0 && Math.random() < 0.8) {
            const pickP = w.placed[Math.floor(Math.random() * w.placed.length)];
            const gx = Math.max(0, Math.min(WORLD_N - 1, pickP.tx + Math.floor(pickP.w / 2)));
            const gy = Math.max(0, Math.min(WORLD_N - 1, pickP.ty + pickP.h));
            if (isWorldTileWalkable(gx, gy)) {
              goal = { tx: gx, ty: gy, id: pickP.id, uid: pickP.uid };
            } else {
              for (const [dx, dy] of [[0, -1], [-1, 0], [pickP.w, 0], [0, pickP.h]]) {
                const nx = pickP.tx + dx, ny = pickP.ty + dy;
                if (isWorldTileWalkable(nx, ny)) { goal = { tx: nx, ty: ny, id: pickP.id, uid: pickP.uid }; break; }
              }
            }
          }
          if (!goal) {
            for (let tries = 0; tries < 20; tries++) {
              const rx = 12 + Math.floor(Math.random() * 16);
              const ry = 12 + Math.floor(Math.random() * 16);
              if (isWorldTileWalkable(rx, ry)) { goal = { tx: rx, ty: ry, id: null, uid: null }; break; }
            }
          }
          if (goal) {
            const path = findPathBFS(cur.tx, cur.ty, goal.tx, goal.ty);
            if (path.length > 0) {
              a.path = path;
              a.targetId = goal.id;
              a.targetUid = goal.uid;
              a.carrying = (goal.id === 'barn' || goal.id === 'windmill') ? 'icon_wood' : null;
              const meta = goal.id ? SHOP_ITEMS.find(i => i.id === goal.id) : null;
              a.bubble = meta && meta.collect ? meta.collect.icon : goal.id === 'market' || goal.id === 'windmill' ? 'icon_coin' : goal.id === 'barn' ? 'icon_wood' : goal.id === 'cottage' ? 'tile_meal' : 'icon_flower';
            } else {
              a.pause = 0.8;
            }
          } else {
            a.pause = 1.0;
          }
        }
        continue;
      }

      if (a.path.length === 0) {
        if (a.targetId === 'cottage' || a.targetId === 'barn') {
          a.state = 'entering';
          a.indoorUid = a.targetUid;
          a.enterProg = 0;
        } else {
          a.pause = 1.8 + Math.random() * 1.8;
          a.fxTimer = 0;
        }
        continue;
      }
      const next = a.path[0];
      const tx = next.tx * TILE_PX + TILE_PX / 2;
      const ty = next.ty * TILE_PX + TILE_PX / 2;
      const dx = tx - a.wx;
      const dy = ty - a.wy;
      const dist = Math.hypot(dx, dy);
      if (dist < 4) {
        a.wx = tx;
        a.wy = ty;
        a.path.shift();
      } else {
        a.dir = dx >= 0 ? 1 : -1;
        const step = Math.min(dist, a.speed * dt);
        a.wx += (dx / dist) * step;
        a.wy += (dy / dist) * step;
      }
    }
    state.worldActive = worldActive;
  }

  function renderVillageWorld(ctx) {
    clampCamera();
    const w = ensureWorld();
    const z = state.cam.zoom;

    // Sky/ground backdrop behind map edges
    ctx.fillStyle = '#3b6a24';
    ctx.fillRect(0, 0, STAGE_W, STAGE_H);

    // Compute visible tile bounds for fast 60 fps culling
    const minWX = state.cam.x - (STAGE_W / 2) / z;
    const maxWX = state.cam.x + (STAGE_W / 2) / z;
    const minWY = state.cam.y - (STAGE_H / 2) / z;
    const maxWY = state.cam.y + (STAGE_H / 2) / z;
    const tx0 = Math.max(0, Math.floor(minWX / TILE_PX) - 1);
    const tx1 = Math.min(WORLD_N - 1, Math.ceil(maxWX / TILE_PX) + 1);
    const ty0 = Math.max(0, Math.floor(minWY / TILE_PX) - 1);
    const ty1 = Math.min(WORLD_N - 1, Math.ceil(maxWY / TILE_PX) + 1);

    ctx.save();
    ctx.translate(STAGE_W / 2, STAGE_H / 2);
    ctx.scale(z, z);
    ctx.translate(-state.cam.x, -state.cam.y);

    // 1. Draw visible 40x40 ground tiles
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = getGroundTileKey(tx, ty);
        drawSprite(ctx, key, tx * TILE_PX, ty * TILE_PX, TILE_PX + 1, TILE_PX + 1);
        if (!isWorldTileUnlocked(tx, ty)) {
          ctx.fillStyle = 'rgba(22, 34, 18, 0.52)';
          ctx.fillRect(tx * TILE_PX, ty * TILE_PX, TILE_PX + 1, TILE_PX + 1);
        }
      }
    }

    // 2. Subtle grid overlay when editing or placing
    if (state.editMode || state.placing) {
      ctx.strokeStyle = 'rgba(255, 248, 220, 0.24)';
      ctx.lineWidth = 1 / z;
      for (let tx = tx0; tx <= tx1 + 1; tx++) {
        ctx.beginPath();
        ctx.moveTo(tx * TILE_PX, ty0 * TILE_PX);
        ctx.lineTo(tx * TILE_PX, (ty1 + 1) * TILE_PX);
        ctx.stroke();
      }
      for (let ty = ty0; ty <= ty1 + 1; ty++) {
        ctx.beginPath();
        ctx.moveTo(tx0 * TILE_PX, ty * TILE_PX);
        ctx.lineTo((tx1 + 1) * TILE_PX, ty * TILE_PX);
        ctx.stroke();
      }
    }

    // 3. Unlockable outer plot signs (clamped inside visible viewport so NEVER cut off!)
    ['north', 'south', 'west', 'east'].forEach(pk => {
      if (w.unlockedPlots.includes(pk)) return;
      const plot = LAND_PLOTS[pk];
      const pMinX = plot.x0 * TILE_PX;
      const pMaxX = (plot.x1 + 1) * TILE_PX;
      const pMinY = plot.y0 * TILE_PX;
      const pMaxY = (plot.y1 + 1) * TILE_PX;
      // Overlap check against current visible viewport
      if (pMaxX < minWX || pMinX > maxWX || pMaxY < minWY || pMinY > maxWY) return;
      const padX = 96 / z;
      const padTop = 186 / z;
      const padBot = 136 / z;
      const cx = Math.max(Math.max(pMinX, minWX) + padX, Math.min(Math.min(pMaxX, maxWX) - padX, (pMinX + pMaxX) / 2));
      const cy = Math.max(Math.max(pMinY, minWY) + padTop, Math.min(Math.min(pMaxY, maxWY) - padBot, (pMinY + pMaxY) / 2));
      const uTitle = `Unlock ${plot.label}`;
      const uSub = `${plot.coins}🪙 • ${plot.wood} wood`;
      ctx.save();
      ctx.font = '900 24px "Trebuchet MS", "Segoe UI Rounded", system-ui, sans-serif';
      const uw = Math.max(240, Math.max(ctx.measureText(uTitle).width, ctx.measureText(uSub).width) + 38);
      const uh = 74;
      ctx.fillStyle = 'rgba(61, 28, 9, 0.94)';
      ctx.strokeStyle = '#ffcf60';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(cx - uw / 2, cy - uh / 2, uw, uh, 16);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      drawOutlinedText(ctx, uTitle, cx, cy - 13, 24, '#fff7e0', '#2b1206', 'center', 3.5);
      drawOutlinedText(ctx, uSub, cx, cy + 16, 24, '#ffe37e', '#2b1206', 'center', 3.5);
    });

    // 4. Merged Y-depth sort of placed items, auto-connecting fences/gates & BFS walking characters
    const actors = ensureWorldActors();
    const fenceEntries = Object.entries(w.fences || {}).map(([k, kind]) => {
      const [fx, fy] = k.split(',').map(Number);
      return { kind: 'fence', y: (fy + 0.85) * TILE_PX, tx: fx, ty: fy, fKind: kind };
    });
    const drawList = [
      ...w.placed.map(p => ({ kind: 'item', y: (p.ty + p.h) * TILE_PX, p })),
      ...fenceEntries,
      ...actors.map(a => ({ kind: 'actor', y: a.wy, a })),
    ].sort((a, b) => a.y - b.y);

    for (const entry of drawList) {
      if (entry.kind === 'fence') {
        drawFenceTile(ctx, entry.tx, entry.ty, entry.fKind, w.fences);
      } else if (entry.kind === 'item') {
        const p = entry.p;
        const meta = SHOP_ITEMS.find(i => i.id === p.id);
        if (!meta) continue;
        const footW = p.w * TILE_PX;
        const footH = p.h * TILE_PX;
        const cx = p.tx * TILE_PX + footW / 2;
        const by = p.ty * TILE_PX + footH;
        const lvl = meta.category === 'building' ? getInstanceLevel(p, meta.id) : 1;
        const occupied = Boolean(state.worldActive && state.worldActive[p.uid]);
        const anim = state.popInAnims[meta.id] || 0;
        const bounce = anim > 0 ? ((1 - anim) < 0.65 ? ((1 - anim) / 0.65) * 1.15 : 1.15 - (((1 - anim) - 0.65) / 0.35) * 0.15) : 1;
        const scale = (meta.category === 'building' ? (lvl === 3 ? 1.14 : lvl === 2 ? 1.06 : 1.0) : 1.0) * bounce;

        ctx.save();
        ctx.translate(cx, by);
        ctx.scale(scale, scale);
        // Warm glowing window halo for Lv.3 or when occupied indoors (Cottage/Barn)
        if ((meta.category === 'building' && lvl >= 3) || (occupied && (meta.id === 'cottage' || meta.id === 'barn'))) {
          const g = ctx.createRadialGradient(0, -footH * 0.45, 6, 0, -footH * 0.45, footW * 0.72);
          g.addColorStop(0, 'rgba(255, 228, 125, 0.58)');
          g.addColorStop(1, 'rgba(255, 160, 40, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(0, -footH * 0.45, footW * 0.72, 0, Math.PI * 2);
          ctx.fill();
        }
        if (meta.category === 'building' && lvl >= 2) {
          drawSpriteFit(ctx, 'bush_mixed', -footW * 0.42, 0, 32, 24, 'bottom');
          drawSpriteFit(ctx, 'lantern', footW * 0.44, 0, 24, 34, 'bottom');
        }
        if (meta.id === 'windmill') {
          ctx.save();
          ctx.rotate(Math.sin(state.time * (occupied ? 5.2 : 2.1)) * 0.015);
          drawSpriteFit(ctx, meta.sprite, 0, 0, footW * 1.12, Math.max(footH * 1.35, footW * 1.05), 'bottom');
          ctx.restore();
        } else {
          drawSpriteFit(ctx, meta.sprite, 0, 0, footW * 1.12, Math.max(footH * 1.35, footW * 1.05), 'bottom');
        }
        if (state.selectedUid === p.uid) {
          ctx.strokeStyle = '#ffe259';
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.roundRect(-footW / 2, -footH, footW, footH, 8);
          ctx.stroke();
        }
        ctx.restore();
      } else {
        const a = entry.a;
        if (a.state === 'indoor') continue;
        const def = VILLAGERS[a.id];
        const moving = a.path.length > 0;
        const walkBounce = moving ? Math.abs(Math.sin(state.time * 10 + a.wx * 0.04)) * 7 : Math.abs(Math.sin(state.time * 2.6 + a.wx * 0.05)) * 3;
        const tilt = moving ? Math.sin(state.time * 10 + a.wx * 0.04) * 0.08 : 0;
        let doorScale = 1, alpha = 1;
        if (a.state === 'entering' || a.state === 'exiting') {
          doorScale = 1 - (a.enterProg || 0) * 0.45;
          alpha = Math.max(0, 1 - (a.enterProg || 0));
        }
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = 'rgba(28, 16, 6, 0.28)';
        ctx.beginPath();
        ctx.ellipse(a.wx, a.wy - 2, 16 * doorScale, 5 * doorScale, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(a.wx, a.wy - walkBounce);
        ctx.rotate(tilt);
        ctx.scale(a.dir * doorScale, doorScale);
        drawSpriteFit(ctx, moving ? def.idle : def.happy, 0, 0, 48, 56, 'bottom');
        ctx.restore();
        if (a.carrying && alpha > 0.4) {
          drawSpriteFit(ctx, a.carrying, a.wx + a.dir * 18, a.wy - walkBounce - 20, 22, 22);
        }
        if (!moving && a.bubble && alpha > 0.5) {
          ctx.save();
          ctx.fillStyle = '#fff8e8';
          ctx.strokeStyle = '#6e3a16';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(a.wx, a.wy - 66, 12, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
          drawSpriteFit(ctx, a.bubble, a.wx, a.wy - 66, 16, 16);
        }
      }
    }

    // Chimney smoke above occupied Cottage / Barn in the 40x40 world
    if (state.worldSmoke) {
      for (const sm of state.worldSmoke) {
        ctx.save();
        ctx.fillStyle = `rgba(255, 248, 232, ${Math.max(0, sm.alpha)})`;
        ctx.beginPath();
        ctx.arc(sm.x, sm.y, sm.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // 5. Level & ready badges ON TOP of characters so never covered!
    for (const p of w.placed) {
      const meta = SHOP_ITEMS.find(i => i.id === p.id);
      if (!meta) continue;
      const cx = (p.tx + p.w / 2) * TILE_PX;
      const by = (p.ty + p.h) * TILE_PX;
      if (meta.category === 'building') {
        const lvl = getInstanceLevel(p, meta.id);
        const label = lvl >= 3 ? 'Lv.3 ★' : `Lv.${lvl}`;
        ctx.save();
        ctx.fillStyle = lvl >= 3 ? '#6b3b09' : '#3d1c09';
        ctx.strokeStyle = lvl >= 3 ? '#ffd84d' : '#f2c472';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(cx - 42, by - 6, 84, 30, 15);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        drawOutlinedText(ctx, label, cx, by + 9, 24, lvl >= 3 ? '#ffe875' : '#fff5d8', '#2b1206', 'center', 3);
      }
      if ((meta.id === 'windmill' || meta.collect) && getInstanceRemainingMs(p, meta.id) === 0) {
        const icon = meta.id === 'windmill' ? 'icon_coin' : meta.collect.icon;
        drawSpriteFit(ctx, icon, cx, p.ty * TILE_PX - 12 + Math.sin(state.time * 5 + p.uid) * 4, 26, 26);
      }
    }

    // 6. Placement & drag-to-draw tile preview (green = valid, red = blocked!)
    if (state.drawPreview) {
      const dp = state.drawPreview;
      ctx.save();
      ctx.fillStyle = dp.valid ? 'rgba(92, 224, 92, 0.42)' : 'rgba(235, 68, 52, 0.45)';
      ctx.strokeStyle = dp.valid ? '#7dff7d' : '#ff6b5b';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(dp.tx * TILE_PX + 2, dp.ty * TILE_PX + 2, TILE_PX - 4, TILE_PX - 4, 6);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    if (state.placing) {
      const pl = state.placing;
      const valid = canPlaceWorldItem(pl.id, pl.tx, pl.ty, pl.fromUid);
      const px = pl.tx * TILE_PX;
      const py = pl.ty * TILE_PX;
      const pw = pl.w * TILE_PX;
      const ph = pl.h * TILE_PX;
      ctx.save();
      ctx.fillStyle = valid ? 'rgba(92, 224, 92, 0.42)' : 'rgba(235, 68, 52, 0.45)';
      ctx.strokeStyle = valid ? '#7dff7d' : '#ff6b5b';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 8);
      ctx.fill();
      ctx.stroke();
      const meta = SHOP_ITEMS.find(i => i.id === pl.id);
      if (meta) {
        ctx.globalAlpha = 0.78;
        drawSpriteFit(ctx, meta.sprite, px + pw / 2, py + ph, pw * 1.12, Math.max(ph * 1.35, pw * 1.05), 'bottom');
      }
      ctx.restore();
    }

    ctx.restore();

    // ---------------- FIXED SCREEN-SPACE UI (never pans/zooms!) ----------------
    drawTopBar(ctx, true);

    // Edit / Done toggle + Zoom buttons
    drawCanvasButton(
      ctx, 'world_edit_btn', state.editMode ? 'btn_green' : 'btn_yellow',
      142, 92, 94, 42, state.editMode ? 'Done' : 'Edit',
      () => {
        AudioFX.click();
        state.editMode = !state.editMode;
        state.editTool = 'move';
        state.selectedUid = null;
      }, null, 17
    );
    drawCanvasButton(ctx, 'world_zoom_out', 'btn_yellow', 248, 92, 42, 42, '−', () => {
      state.cam.zoom = Math.max(0.55, state.cam.zoom - 0.16); clampCamera();
    }, null, 22);
    drawCanvasButton(ctx, 'world_zoom_in', 'btn_yellow', 298, 92, 42, 42, '+', () => {
      state.cam.zoom = Math.min(1.8, state.cam.zoom + 0.16); clampCamera();
    }, null, 22);

    // Area switcher pills
    if (isVillageComplete()) {
      drawCanvasButton(ctx, 'village_snow_toggle', 'btn_green', 352, 92, 90, 42, 'Snow ❄', () => {
        AudioFX.click(); state.villageArea = 3; saveNow();
      }, null, 13);
      drawCanvasButton(ctx, 'village_weekly_btn', 'btn_yellow', 448, 92, 78, 42, 'Weekly', () => {
        AudioFX.click(); openWeeklyGoals();
      }, null, 13);
    } else if (isArea2Unlocked()) {
      drawCanvasButton(ctx, 'village_area_toggle', 'btn_green', 368, 92, 154, 42, 'Area 2 →', () => {
        AudioFX.click(); state.villageArea = 2; saveNow();
      }, null, 16);
    }

    // Placement Confirm / Cancel bar (charges ONLY on Confirm; Cancel is free!)
    if (state.placing) {
      const pl = state.placing;
      const valid = canPlaceWorldItem(pl.id, pl.tx, pl.ty, pl.fromUid);
      drawCanvasButton(ctx, 'place_cancel', 'btn_yellow', 32, 786, 220, 56, 'Cancel (Free)', cancelPlacement, null, 18);
      drawCanvasButton(
        ctx, 'place_confirm', valid ? 'btn_green' : 'btn_yellow',
        288, 786, 220, 56,
        pl.isNew ? `Confirm (${pl.cost}🪙)` : 'Confirm',
        confirmPlacement, null, 18
      );
      drawOutlinedText(ctx, 'Drag on map to place • Green = OK', STAGE_W / 2, 764, 15, '#fff8e0', '#3d1c09', 'center', 3.5);
    } else if (state.editMode) {
      // Edit mode 2-row compact toolbar: Move | Fence | Gate | Path  //  Water | Erase | Undo | Bag
      const r1Y = 740;
      const r2Y = 794;
      const fenceUnlocked = state.owned.includes('fence');
      const fenceCount = Object.keys(w.fences || {}).length;
      drawCanvasButton(ctx, 'tool_move', state.editTool === 'move' ? 'btn_green' : 'btn_yellow', 14, r1Y, 122, 48, 'Move', () => {
        AudioFX.click(); state.editTool = 'move'; state.drawPreview = null;
      }, null, 15);
      drawCanvasButton(ctx, 'tool_fence', state.editTool === 'fence' ? 'btn_green' : 'btn_yellow', 144, r1Y, 122, 48, fenceUnlocked ? 'Fence' : 'Fence 🔒', () => {
        if (!fenceUnlocked) { AudioFX.invalid(); showToast('Buy Timber Fence once in Shop to unlock!'); return; }
        AudioFX.click(); state.editTool = 'fence'; state.selectedUid = null;
      }, null, 14);
      drawCanvasButton(ctx, 'tool_gate', state.editTool === 'gate' ? 'btn_green' : 'btn_yellow', 274, r1Y, 122, 48, fenceUnlocked ? 'Gate' : 'Gate 🔒', () => {
        if (!fenceUnlocked) { AudioFX.invalid(); showToast('Buy Timber Fence once in Shop to unlock!'); return; }
        AudioFX.click(); state.editTool = 'gate'; state.selectedUid = null;
      }, null, 14);
      drawCanvasButton(ctx, 'tool_path', state.editTool === 'path' ? 'btn_green' : 'btn_yellow', 404, r1Y, 122, 48, 'Path', () => {
        AudioFX.click(); state.editTool = 'path'; state.selectedUid = null;
      }, null, 15);

      drawCanvasButton(ctx, 'tool_water', state.editTool === 'water' ? 'btn_green' : 'btn_yellow', 14, r2Y, 122, 48, 'Water', () => {
        AudioFX.click(); state.editTool = 'water'; state.selectedUid = null;
      }, null, 15);
      drawCanvasButton(ctx, 'tool_erase', state.editTool === 'erase' ? 'btn_green' : 'btn_yellow', 144, r2Y, 122, 48, 'Erase', () => {
        AudioFX.click(); state.editTool = 'erase'; state.selectedUid = null;
      }, null, 15);
      drawCanvasButton(ctx, 'tool_undo', state.undoStack.length > 0 ? 'btn_green' : 'btn_yellow', 274, r2Y, 122, 48, `Undo(${state.undoStack.length})`, () => {
        undoLastStroke();
      }, null, 14);
      drawCanvasButton(ctx, 'tool_stored', 'btn_yellow', 404, r2Y, 122, 48, `Bag(${w.stored.length})`, () => {
        AudioFX.click(); openStoredModal();
      }, null, 14);

      if (state.editTool === 'fence' || state.editTool === 'gate') {
        drawOutlinedText(ctx, `Fences: ${fenceCount}/${MAX_FENCES} • 1 finger draws, 2 fingers pan/zoom`, STAGE_W / 2, 726, 13, '#fff7e0', '#3d1c09', 'center', 3);
      }

      if (state.selectedUid !== null) {
        const sel = w.placed.find(p => p.uid === state.selectedUid);
        if (sel) {
          drawCanvasButton(ctx, 'sel_move', 'btn_green', 86, 682, 174, 48, 'Move Item', () => {
            AudioFX.click();
            enterPlacementMode(sel.id, false, 0, sel.uid);
          }, null, 16);
          drawCanvasButton(ctx, 'sel_store', 'btn_yellow', 280, 682, 174, 48, 'Store Away', () => {
            AudioFX.click();
            w.placed = w.placed.filter(x => x.uid !== sel.uid);
            w.stored.push({ id: sel.id, level: sel.level || 1, lastCollect: sel.lastCollect || 0 });
            state.selectedUid = null;
            saveNow();
            showToast('Stored! Re-place anytime for free.');
          }, null, 16);
        }
      }
    }

    // Fixed bottom dock
    drawCanvasButton(ctx, 'village_shop', 'btn_green', 34, 864, 224, 62, 'Shop Buildings', () => {
      AudioFX.click(); openShop();
    }, null, 20);
    drawCanvasButton(ctx, 'village_play', 'btn_yellow', 282, 864, 224, 62, 'Play Puzzle', () => {
      AudioFX.click(); startClassicGame(false);
    }, 'btn_play_icon', 20);
  }

  function renderVillage(ctx) {
    const area2Unlocked = isArea2Unlocked();
    const snowyUnlocked = isVillageComplete();
    const inArea2 = area2Unlocked && state.villageArea === 2;
    const inSnowy = snowyUnlocked && state.villageArea === 3;
    if (!inArea2 && !inSnowy) {
      renderVillageWorld(ctx);
      return;
    }

    drawCoverBackground(ctx);
    // Falling leaves strictly behind UI
    drawLeaves(ctx);
    drawTopBar(ctx, true);

    if (inSnowy) {
      // Snowy Meadow (Area 3 — unlocked when ALL 5 buildings reach Lv.3!)
      ctx.fillStyle = 'rgba(205, 232, 255, 0.34)';
      ctx.fillRect(0, 0, STAGE_W, STAGE_H);
      // Soft snowbanks & winter tint across the meadow
      ctx.save();
      ctx.fillStyle = 'rgba(244, 250, 255, 0.45)';
      ctx.beginPath();
      ctx.ellipse(270, 745, 310, 145, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      drawSpriteFit(ctx, 'pond', 272, 650, 240, 130);
      WINTER_ITEMS.forEach(wi => {
        if (state.winterOwned.includes(wi.id)) {
          drawSpriteFit(ctx, wi.sprite, wi.x, wi.y, wi.w, wi.w * 1.12, 'bottom');
        }
      });

      // Gentle falling snow particles
      if (!state.snowflakes.length) {
        for (let i = 0; i < 28; i++) {
          state.snowflakes.push({ x: Math.random() * STAGE_W, y: Math.random() * STAGE_H, r: 2 + Math.random() * 2.5, vy: 28 + Math.random() * 26, ph: Math.random() * 6.28 });
        }
      }
      ctx.save();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      for (const sn of state.snowflakes) {
        sn.y += sn.vy * 0.016;
        sn.x += Math.sin(state.time * 1.4 + sn.ph) * 0.4;
        if (sn.y > STAGE_H) { sn.y = -6; sn.x = Math.random() * STAGE_W; }
        ctx.beginPath();
        ctx.arc(sn.x, sn.y, sn.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      drawOutlinedText(ctx, 'Snowy Meadow ❄', STAGE_W / 2, 146, 17, '#f0f8ff', '#1c3b5c', 'center', 4);
      const sortedSnow = state.actors.slice().sort((a, b) => a.y - b.y);
      for (const actor of sortedSnow) drawVillageActor(ctx, actor);

      drawCanvasButton(ctx, 'snow_shop', 'btn_green', 24, 804, 156, 48, 'Winter Shop', () => {
        AudioFX.click();
        openWinterShop();
      }, null, 15);
      drawCanvasButton(ctx, 'snow_weekly', 'btn_yellow', 192, 804, 156, 48, 'Weekly Goals', () => {
        AudioFX.click();
        openWeeklyGoals();
      }, null, 15);
      drawCanvasButton(ctx, 'snow_hard', 'btn_yellow', 360, 804, 156, 48, 'Hard Puzzle', () => {
        AudioFX.click();
        startHardGame();
      }, null, 15);
    } else if (inArea2) {
      ctx.fillStyle = 'rgba(72, 168, 224, 0.14)';
      ctx.fillRect(0, 0, STAGE_W, STAGE_H);
      drawSpriteFit(ctx, 'tree_green', 86, 430, 128, 138, 'bottom');
      drawSpriteFit(ctx, 'tree_autumn', 454, 430, 128, 138, 'bottom');
      drawSpriteFit(ctx, 'pond', 272, 650, 290, 160);
      const bBox = drawSpriteFit(ctx, 'b_bridge', 272, 635, 228, 126, 'bottom');
      registerHitbox('village_b_bridge', bBox.x, bBox.y, bBox.w, bBox.h, () => {
        AudioFX.click();
        openBuildingModal('bridge');
      });
      drawSpriteFit(ctx, 'bush_pink', 110, 625, 102, 82, 'bottom');
      drawSpriteFit(ctx, 'bush_mixed', 432, 635, 108, 86, 'bottom');
      drawSpriteFit(ctx, 'lantern', 120, 745, 72, 92, 'bottom');
      drawSpriteFit(ctx, 'fence', 416, 758, 146, 74, 'bottom');
      drawOutlinedText(ctx, `Sunny Brook • Area 2  (Lv.${getBuildingLevel('bridge')})`, STAGE_W / 2, 146, 16, '#fff8e2', '#3d1c09', 'center', 3.5);

      const sortedA2 = state.actors.slice().sort((a, b) => a.y - b.y);
      for (const actor of sortedA2) drawVillageActor(ctx, actor);
    } else {
      // Starter pond + water ripples when Rabbit visits!
      const pondBox = drawSpriteFit(ctx, 'pond', POND_ITEM.village.x, POND_ITEM.village.y, POND_ITEM.village.w, 108);
      for (const rp of state.ripples) {
        ctx.save();
        ctx.strokeStyle = `rgba(255, 255, 255, ${rp.alpha})`;
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.ellipse(rp.x, rp.y, rp.r, rp.r * 0.45, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(185, 240, 255, ${rp.alpha * 0.7})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.ellipse(rp.x, rp.y, rp.r * 0.6, rp.r * 0.27, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      if (getItemRemainingMs('pond') === 0) {
        const bob = Math.sin(state.time * 5 + 1) * 5;
        drawSpriteFit(ctx, 'icon_flower', POND_ITEM.village.x, pondBox.y + 6 + bob, 30, 30);
      }
      registerHitbox('village_pond', pondBox.x, pondBox.y, pondBox.w, pondBox.h, () => {
        AudioFX.click();
        openBuildingModal('pond');
      });

      // Empty unbought building spots (never visited by characters!)
      const emptyBuildings = SHOP_ITEMS.filter(item => item.category === 'building' && !state.owned.includes(item.id));
      for (const item of emptyBuildings) {
        const bw = item.village.w * 0.86;
        const bh = bw * 0.62;
        const bx = item.village.x - bw / 2;
        const by = item.village.y - bh;
        ctx.save();
        ctx.fillStyle = 'rgba(255, 244, 214, 0.22)';
        ctx.strokeStyle = 'rgba(255, 244, 214, 0.65)';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 16);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.24;
        drawSpriteFit(ctx, item.sprite, item.village.x, item.village.y - 4, bw * 0.86, bh * 0.86, 'bottom');
        ctx.restore();

        const pw = 88;
        const ph = 24;
        ctx.save();
        ctx.fillStyle = 'rgba(68, 34, 15, 0.82)';
        ctx.strokeStyle = 'rgba(255, 224, 130, 0.85)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(item.village.x - pw / 2, item.village.y - ph / 2 - 4, pw, ph, 12);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        drawSpriteFit(ctx, 'icon_coin', item.village.x - 24, item.village.y - 4, 18, 18);
        drawOutlinedText(ctx, `${item.cost}`, item.village.x + 10, item.village.y - 3, 14, '#fff7e0', '#3d1c09', 'center', 2.5);

        registerHitbox('empty_spot_' + item.id, bx, by, bw, bh, () => {
          AudioFX.click();
          openShop();
        });
      }

      // MERGED Y-DEPTH SORT: owned buildings/decor AND characters drawn in ground order!
      const ownedItems = SHOP_ITEMS.filter(item => state.owned.includes(item.id));
      const drawList = [
        ...ownedItems.map(item => ({ kind: 'item', y: item.village.y, item })),
        ...state.actors.map(actor => ({ kind: 'actor', y: actor.y, actor })),
      ].sort((a, b) => a.y - b.y);

      for (const entry of drawList) {
        if (entry.kind === 'item') drawVillageItem(ctx, entry.item);
        else drawVillageActor(ctx, entry.actor);
      }

      // Draw crisp level pill badges ON TOP of characters so they are NEVER covered!
      drawVillageLevelBadges(ctx, ownedItems);

      // Indoor chimney smoke rising cleanly above roofs
      for (const sm of state.villageSmoke) {
        ctx.save();
        ctx.fillStyle = `rgba(255, 248, 232, ${Math.max(0, sm.alpha)})`;
        ctx.beginPath();
        ctx.arc(sm.x, sm.y, sm.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      const dBonus = getDecorBonus();
      drawOutlinedText(
        ctx,
        dBonus > 0
          ? `Owned: ${ownedItems.length}/${SHOP_ITEMS.length}  •  Level bonus: +${dBonus} coins`
          : `Buildings & Decor: ${ownedItems.length}/${SHOP_ITEMS.length}`,
        STAGE_W / 2, 146, 15, '#fff8e2', '#3d1c09', 'center', 3.5
      );
    }

    // Area switcher pills (Area 2 when Bridge+10 Lv, Snowy Meadow when all 5 buildings reach Lv.3!)
    if (snowyUnlocked) {
      drawCanvasButton(
        ctx, 'village_snow_toggle', inSnowy ? 'btn_yellow' : 'btn_green',
        214, 92, 146, 42,
        inSnowy ? '← Village' : 'Snowy ❄',
        () => {
          AudioFX.click();
          state.villageArea = inSnowy ? 1 : 3;
          saveNow();
        },
        null, 16
      );
      drawCanvasButton(
        ctx, 'village_weekly_btn', 'btn_yellow',
        368, 92, 154, 42,
        'Weekly Goals',
        () => {
          AudioFX.click();
          openWeeklyGoals();
        },
        null, 15
      );
    } else if (area2Unlocked) {
      drawCanvasButton(
        ctx, 'village_area_toggle', inArea2 ? 'btn_yellow' : 'btn_green',
        368, 92, 154, 42,
        inArea2 ? '← Area 1' : 'Area 2 →',
        () => {
          AudioFX.click();
          state.villageArea = inArea2 ? 1 : 2;
          saveNow();
        },
        null, 17
      );
    }

    // Sparkles & floating coin popups in Village
    for (const sp of state.sparkles) {
      const p = sp.life / sp.max;
      ctx.save();
      ctx.globalAlpha = p;
      drawSpriteFit(ctx, sp.key, sp.x, sp.y, sp.size, sp.size);
      ctx.restore();
    }
    for (const p of state.popups) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life / p.max);
      drawOutlinedText(ctx, p.text, p.x, p.y, 18, '#ffe97a', '#3d1b08', 'center', 4);
      ctx.restore();
    }

    // Sparkles on tap
    for (const sp of state.sparkles) {
      const p = sp.life / sp.max;
      ctx.save();
      ctx.globalAlpha = p;
      drawSpriteFit(ctx, sp.key, sp.x, sp.y, sp.size, sp.size);
      ctx.restore();
    }

    // Bottom navigation dock centered with extra small-screen bottom clearance
    drawCanvasButton(ctx, 'village_shop', 'btn_green', 34, 864, 224, 62, 'Shop Buildings', () => {
      AudioFX.click();
      openShop();
    }, null, 20);
    drawCanvasButton(ctx, 'village_play', 'btn_yellow', 282, 864, 224, 62, 'Play Puzzle', () => {
      AudioFX.click();
      startClassicGame(false);
    }, 'btn_play_icon', 20);

    // Ownership badge removed (now rendered dynamically above per area!)
  }

  function drawLeaves(ctx) {
    for (const l of state.leaves) {
      ctx.save();
      ctx.translate(l.x, l.y);
      ctx.rotate(l.rot);
      drawSpriteFit(ctx, l.key, 0, 0, l.size, l.size);
      ctx.restore();
    }
  }

  // --------------------------------------------------------------------------
  // 12. DOM OVERLAY SCREENS (Shop, Collection, Settings, Level Complete, Board Full)
  // --------------------------------------------------------------------------
  const uiLayer = document.getElementById('ui-layer');
  const POPUP_OPEN_GUARD_MS = 350;
  let popupOpenedAt = 0;
  let lastPopupTitle = null;
  let lastCanvasTapAt = 0;

  function logPopup(action, title, eventType) {
    console.log(`[Popup] ${action}: "${title}" (via ${eventType})`);
  }

  let dailyGiftCountdownTimer = null;

  function stopDailyGiftCountdown() {
    if (dailyGiftCountdownTimer) {
      clearInterval(dailyGiftCountdownTimer);
      dailyGiftCountdownTimer = null;
    }
  }

  function clearOverlayDOM(reason = 'clearOverlayDOM') {
    stopDailyGiftCountdown();
    if (lastPopupTitle) {
      logPopup('CLOSE', lastPopupTitle, reason);
      lastPopupTitle = null;
    }
    uiLayer.innerHTML = '';
    state.confirmReset = false;
  }

  function showToast(msg) {
    const old = uiLayer.querySelector('.toast');
    if (old) old.remove();
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    uiLayer.appendChild(el);
    setTimeout(() => { if (el.parentNode) el.remove(); }, 2200);
  }

  function makePopupShell(titleText, onClose, allowBackdropClose = true) {
    clearOverlayDOM('replace');
    popupOpenedAt = Date.now();
    lastPopupTitle = titleText;
    logPopup('OPEN', titleText, 'makePopupShell');
    const backdrop = document.createElement('div');
    backdrop.className = 'overlay-backdrop';
    if (allowBackdropClose) {
      backdrop.addEventListener('click', e => {
        if (e.target !== backdrop) return;
        const sinceOpen = Date.now() - popupOpenedAt;
        const sinceTap = Date.now() - lastCanvasTapAt;
        if (sinceOpen < POPUP_OPEN_GUARD_MS || sinceTap < POPUP_OPEN_GUARD_MS) {
          logPopup('IGNORED_BACKDROP', titleText, `${e.type} (${sinceOpen}ms since open, ${sinceTap}ms since canvas tap)`);
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        logPopup('CLOSE_REQUEST', titleText, `backdrop:${e.type}`);
        AudioFX.click();
        onClose();
      });
    }

    const card = document.createElement('div');
    card.className = 'popup-card';

    const header = document.createElement('div');
    header.className = 'popup-header';

    const title = document.createElement('div');
    title.className = 'popup-title';
    title.textContent = titleText;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'sprite-close-btn';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.appendChild(createSpriteCanvas('btn_close', 44));
    closeBtn.addEventListener('click', e => {
      const sinceOpen = Date.now() - popupOpenedAt;
      const sinceTap = Date.now() - lastCanvasTapAt;
      if (sinceOpen < POPUP_OPEN_GUARD_MS || sinceTap < POPUP_OPEN_GUARD_MS) {
        logPopup('IGNORED_CLOSE', titleText, `${e.type} (${sinceOpen}ms since open, ${sinceTap}ms since canvas tap)`);
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      logPopup('CLOSE_REQUEST', titleText, `closeBtn:${e.type}`);
      AudioFX.click();
      onClose();
    });

    header.append(title, closeBtn);
    card.appendChild(header);
    backdrop.appendChild(card);
    uiLayer.appendChild(backdrop);

    const scroll = document.createElement('div');
    scroll.className = 'popup-scroll';
    card.appendChild(scroll);

    return { backdrop, card, scroll };
  }

  function openShop() {
    state.modal = 'shop';
    renderShopOverlay();
  }

  function renderShopOverlay() {
    const { card, scroll } = makePopupShell('Village Shop', () => {
      state.modal = null;
      clearOverlayDOM();
    });

    // Coins pill shown cleanly BELOW the single-line "Village Shop" title
    const coinBar = document.createElement('div');
    coinBar.className = 'shop-coins-pill';
    coinBar.appendChild(createSpriteCanvas('icon_coin', 24));
    const coinTxt = document.createElement('span');
    coinTxt.textContent = `${state.coins} Coins`;
    coinBar.appendChild(coinTxt);
    card.insertBefore(coinBar, scroll);

    // 1. Optional Extra Coins Rewarded Ad card (shown only when platform supports rewarded ads)
    if (RewardedAdManager.isSupported()) {
      const adCard = document.createElement('div');
      adCard.className = 'item-card';
      adCard.style.cssText = 'border-color:#c97f08; background:#fff6d6;';
      const thumb = document.createElement('div');
      thumb.className = 'item-thumb';
      thumb.appendChild(createSpriteCanvas('icon_coin', 48));
      const info = document.createElement('div');
      info.className = 'item-info';
      info.innerHTML = `<div class="item-name">Free Bonus Coins</div><div class="item-desc"><b>+100 Coins</b> • Optional video ad</div>`;
      const adBtn = document.createElement('button');
      adBtn.type = 'button';
      adBtn.className = 'item-action-btn gold';
      adBtn.textContent = '🎬 Watch Ad – Get 100 Coins';
      adBtn.addEventListener('click', () => {
        if (RewardedAdManager.isBusy()) return;
        adBtn.disabled = true;
        adBtn.textContent = '🎬 Loading...';
        const txId = RewardedAdManager.makeTxId('extra-coins');
        RewardedAdManager.request('extra_coins_100', txId, {
          onRewarded: () => {
            state.coins += 100;
            state.topBarPop.coins = 1;
            saveNow();
            AudioFX.buy();
            showToast('+100 Coins!');
            coinTxt.textContent = `${state.coins} Coins`;
            adBtn.disabled = false;
            adBtn.textContent = '🎬 Watch Ad – Get 100 Coins';
          },
          onFailedOrCancelled: () => {
            adBtn.disabled = false;
            adBtn.textContent = '🎬 Watch Ad – Get 100 Coins';
          },
        });
      });
      adCard.append(thumb, info, adBtn);
      scroll.appendChild(adCard);
    }

    SHOP_ITEMS.forEach(item => {
      const isFenceUnlock = item.id === 'fence';
      const fenceOwned = isFenceUnlock && state.owned.includes('fence');
      const count = getOwnedCopyCount(item.id);
      const maxCopies = getItemMaxCopies(item);
      const atMax = isFenceUnlock ? fenceOwned : count >= maxCopies;
      const price = isFenceUnlock ? item.cost : getCopyCost(item);
      const canAfford = state.coins >= price;

      const row = document.createElement('div');
      row.className = 'item-card';

      const thumb = document.createElement('div');
      thumb.className = 'item-thumb';
      thumb.appendChild(createSpriteCanvas(item.sprite, 58));

      const info = document.createElement('div');
      info.className = 'item-info';
      info.innerHTML = isFenceUnlock
        ? `<div class="item-name">${item.name}</div><div class="item-desc">Buy once — unlimited free Fence & Gate building in Edit mode (up to ${MAX_FENCES}).</div>`
        : `<div class="item-name">${item.name}</div><div class="item-desc">${item.desc}<br><b>Owned: ${count}/${maxCopies}</b></div>`;

      const btn = document.createElement('button');
      btn.type = 'button';
      if (atMax) {
        btn.className = 'item-action-btn owned';
        btn.textContent = isFenceUnlock ? 'Unlocked ✓' : `Max ${count}/${maxCopies}`;
      } else {
        btn.className = 'item-action-btn ' + (canAfford ? '' : 'cant-afford');
        btn.textContent = `${price} 🪙`;

        btn.addEventListener('click', () => {
          if (state.coins < price) {
            AudioFX.invalid();
            showToast(`Not enough coins! Need ${price - state.coins} more.`);
            return;
          }
          if (isFenceUnlock) {
            state.coins -= price;
            if (!state.owned.includes('fence')) state.owned.push('fence');
            state.editMode = true;
            state.editTool = 'fence';
            state.villageArea = 1;
            state.screen = 'village';
            state.modal = null;
            clearOverlayDOM();
            AudioFX.buy();
            saveNow();
            showToast('Fence & Gate unlocked forever!');
            return;
          }
          // Enter Placement Mode FIRST — charge coins ONLY after Confirm! Cancel is free!
          AudioFX.click();
          enterPlacementMode(item.id, true, price, null);
        });
      }

      row.append(thumb, info, btn);
      scroll.appendChild(row);
    });
  }

  function openVillagerCard(id) {
    const def = VILLAGERS[id] || VILLAGERS.fox;
    const isActiveQuest = state.quest && state.quest.villager === id;
    const reqText = isActiveQuest
      ? state.quest.label
      : id === 'bunny' && state.owned.includes('cottage')
        ? 'Bunny loves Cottage Chicken requests!'
        : id === 'bear' && state.owned.includes('barn')
          ? 'Bear brings wood to your Red Barn!'
          : id === 'fox' && state.owned.includes('market')
            ? 'Fox trades wood & flowers at the Market!'
            : `${def.name} wants to collect resources in the puzzle!`;
    const rewardCoins = isActiveQuest ? state.quest.rewardCoins : 55;

    const { scroll } = makePopupShell(def.name, () => {
      state.modal = null;
      clearOverlayDOM();
    });

    const hero = document.createElement('div');
    hero.style.cssText = 'display:flex; flex-direction:column; align-items:center; gap:8px; padding:4px 0 8px;';
    hero.appendChild(createSpriteCanvas(def.happy, 104));
    const sub = document.createElement('div');
    sub.style.cssText = 'font-size:15px; font-weight:900; color:#4b2410; text-align:center;';
    sub.textContent = reqText;
    hero.appendChild(sub);
    scroll.appendChild(hero);

    const row = document.createElement('div');
    row.className = 'settings-row';
    row.innerHTML = `<div><div class="s-label">Reward</div><div class="s-sub">+${rewardCoins} coins & resources</div></div>`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'item-action-btn';
    btn.textContent = 'Play Puzzle';
    btn.addEventListener('click', () => {
      AudioFX.click();
      state.modal = null;
      clearOverlayDOM();
      startClassicGame(false);
    });
    row.appendChild(btn);
    scroll.appendChild(row);
  }

  function openBuildingModal(id, inst = null) {
    const item = id === 'pond' ? POND_ITEM : SHOP_ITEMS.find(i => i.id === id);
    if (!item) return;
    if (id !== 'pond' && !state.owned.includes(id)) return;
    state.modal = 'building';
    state.activeBuildingId = id;
    state.activeInstanceUid = inst ? inst.uid : null;
    renderBuildingModal(item, inst);
  }

  function renderBuildingModal(item, inst = null) {
    const w = ensureWorld();
    const activeInst = inst || (state.activeInstanceUid ? w.placed.find(p => p.uid === state.activeInstanceUid) : null);
    const isBuilding = item.category === 'building';
    const lvl = isBuilding ? getInstanceLevel(activeInst, item.id) : 1;
    const { scroll } = makePopupShell(`${item.name}`, () => {
      state.modal = null;
      state.activeBuildingId = null;
      clearOverlayDOM();
    });

    // Hero sprite + level badge (buildings) or type badge (decor/nature)
    const hero = document.createElement('div');
    hero.style.cssText = 'display:flex; flex-direction:column; align-items:center; gap:6px; padding:4px 0 8px;';
    hero.appendChild(createSpriteCanvas(item.sprite, 96));
    const badge = document.createElement('div');
    badge.className = 'shop-coins-pill';
    badge.style.cssText = 'margin:0; align-self:center;';
    badge.textContent = isBuilding ? `Level ${lvl} / 3` : item.category === 'nature' ? 'Starter Meadow' : 'Village Decor';
    hero.appendChild(badge);
    const desc = document.createElement('div');
    desc.style.cssText = 'font-size:13px; font-weight:800; color:#6b3b19; text-align:center;';
    desc.textContent = item.desc;
    hero.appendChild(desc);
    scroll.appendChild(hero);

    // Item-specific effect, timer & action button
    const actionBox = document.createElement('div');
    actionBox.className = 'settings-row';
    actionBox.style.cssText = 'flex-direction:column; align-items:stretch; gap:8px;';

    if (item.collect) {
      // Timed 4-hour collector (per-copy timer!)
      const rem = getInstanceRemainingMs(activeInst, item.id);
      const { res, amount, label } = item.collect;
      const row = document.createElement('div');
      row.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:8px;';
      row.innerHTML = `<div><div class="s-label">Harvest ${amount} ${label}</div><div class="s-sub">${rem === 0 ? `Ready now: +${amount} ${label}!` : `Timer: ${formatDuration(rem)} left`}</div></div>`;
      const colBtn = document.createElement('button');
      colBtn.type = 'button';
      colBtn.className = 'item-action-btn ' + (rem === 0 ? '' : 'cant-afford');
      colBtn.textContent = rem === 0 ? `Collect +${amount}` : `${formatDuration(rem)}`;
      colBtn.addEventListener('click', () => {
        if (getInstanceRemainingMs(activeInst, item.id) > 0) {
          AudioFX.invalid();
          showToast(`Ready in ${formatDuration(getInstanceRemainingMs(activeInst, item.id))}`);
          return;
        }
        state[res] += amount;
        const nowTs = Date.now();
        if (activeInst) activeInst.lastCollect = nowTs;
        else state.itemTimers[item.id] = nowTs;
        AudioFX.buy();
        saveNow();
        showToast(`Collected +${amount} ${label}!`);
        renderBuildingModal(item, activeInst);
      });
      row.appendChild(colBtn);
      actionBox.appendChild(row);
    } else if (item.id === 'cottage') {
      const bonus = lvl === 3 ? '+35 bonus coins' : lvl === 2 ? '+15 bonus coins' : 'active';
      const row = document.createElement('div');
      row.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:8px;';
      row.innerHTML = `<div><div class="s-label">Chicken Requests</div><div class="s-sub">Unlocks <b>Chicken</b> villager quests every 3rd level (${bonus}).</div></div>`;
      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'item-action-btn';
      playBtn.textContent = 'Play';
      playBtn.addEventListener('click', () => {
        AudioFX.click();
        state.modal = null;
        clearOverlayDOM();
        startClassicGame(false);
      });
      row.appendChild(playBtn);
      actionBox.appendChild(row);
    } else if (item.id === 'windmill') {
      const rem = getInstanceRemainingMs(activeInst, 'windmill');
      const reward = lvl === 3 ? 55 : lvl === 2 ? 35 : 20;
      const row = document.createElement('div');
      row.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:8px;';
      row.innerHTML = `<div><div class="s-label">Harvest Coins</div><div class="s-sub">${rem === 0 ? `Ready now: +${reward} coins!` : `Timer: ${formatDuration(rem)} left`}</div></div>`;
      const colBtn = document.createElement('button');
      colBtn.type = 'button';
      colBtn.className = 'item-action-btn ' + (rem === 0 ? '' : 'cant-afford');
      colBtn.textContent = rem === 0 ? `Collect +${reward}` : `${formatDuration(rem)}`;
      colBtn.addEventListener('click', () => {
        if (getInstanceRemainingMs(activeInst, 'windmill') > 0) {
          AudioFX.invalid();
          showToast(`Ready in ${formatDuration(getInstanceRemainingMs(activeInst, 'windmill'))}`);
          return;
        }
        state.coins += reward;
        const nowTs = Date.now();
        if (activeInst) activeInst.lastCollect = nowTs;
        else { state.windmillLastCollect = nowTs; state.itemTimers.windmill = nowTs; }
        AudioFX.buy();
        saveNow();
        showToast(`Collected +${reward} coins from Windmill!`);
        renderBuildingModal(item, activeInst);
      });
      row.appendChild(colBtn);
      actionBox.appendChild(row);
    } else if (item.id === 'barn') {
      const bonus = getBarnHoldBonus();
      const row = document.createElement('div');
      row.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:8px;';
      row.innerHTML = `<div><div class="s-label">Hold Block Slot</div><div class="s-sub">Drag a tray block to <b>HOLD</b> during puzzles.${bonus > 0 ? ` +${bonus} bonus coins when placed!` : ''}</div></div>`;
      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'item-action-btn';
      playBtn.textContent = 'Play';
      playBtn.addEventListener('click', () => {
        AudioFX.click();
        state.modal = null;
        clearOverlayDOM();
        startClassicGame(false);
      });
      row.appendChild(playBtn);
      actionBox.appendChild(row);
    } else if (item.id === 'market') {
      const payout = getMarketPayout();
      actionBox.innerHTML = `<div class="s-label">Trade Goods → ${payout} Coins</div><div class="s-sub">Stock: ${state.wood} wood • ${state.flowers} flowers</div>`;
      const tradeRow = document.createElement('div');
      tradeRow.style.cssText = 'display:flex; gap:8px;';
      const makeTradeBtn = (label, resKey) => {
        const b = document.createElement('button');
        b.type = 'button';
        const ok = state[resKey] >= 10;
        b.className = 'item-action-btn ' + (ok ? '' : 'cant-afford');
        b.style.cssText = 'flex:1; justify-content:center;';
        b.textContent = label;
        b.addEventListener('click', () => {
          if (state[resKey] < 10) {
            AudioFX.invalid();
            showToast(`Not enough ${resKey}! Need 10 (have ${state[resKey]}).`);
            return;
          }
          state[resKey] -= 10;
          state.coins += payout;
          AudioFX.coin();
          saveNow();
          showToast(`Traded 10 ${resKey} for +${payout} coins!`);
          renderBuildingModal(item);
        });
        return b;
      };
      tradeRow.append(makeTradeBtn(`10 Wood → ${payout}🪙`, 'wood'), makeTradeBtn(`10 Flowers → ${payout}🪙`, 'flowers'));
      actionBox.appendChild(tradeRow);
    } else if (item.id === 'bridge') {
      const unlocked = isArea2Unlocked();
      const row = document.createElement('div');
      row.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:8px;';
      row.innerHTML = `<div><div class="s-label">Sunny Brook (Area 2)</div><div class="s-sub">${unlocked ? `Unlocked! Level bonus: +${getBridgeBonus()} coins` : `Complete ${10 - state.levelsCompleted} more level(s) (${state.levelsCompleted}/10)`}</div></div>`;
      if (unlocked) {
        const goBtn = document.createElement('button');
        goBtn.type = 'button';
        goBtn.className = 'item-action-btn';
        goBtn.textContent = state.villageArea === 2 ? 'Area 1' : 'Visit';
        goBtn.addEventListener('click', () => {
          AudioFX.click();
          state.villageArea = state.villageArea === 2 ? 1 : 2;
          state.screen = 'village';
          state.modal = null;
          clearOverlayDOM();
          saveNow();
        });
        row.appendChild(goBtn);
      }
      actionBox.appendChild(row);
    } else {
      // Passive Level Bonus Decor (Path Lantern, Timber Fence)
      const row = document.createElement('div');
      row.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:8px;';
      row.innerHTML = `<div><div class="s-label">Level Complete Bonus</div><div class="s-sub">Active! Grants <b>+5 coins</b> after every completed level.</div></div>`;
      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'item-action-btn';
      playBtn.textContent = 'Play';
      playBtn.addEventListener('click', () => {
        AudioFX.click();
        state.modal = null;
        clearOverlayDOM();
        startClassicGame(false);
      });
      row.appendChild(playBtn);
      actionBox.appendChild(row);
    }
    scroll.appendChild(actionBox);

    // Upgrade section (3 levels max — shown for the 5 upgradeable buildings)
    if (isBuilding && item.upgrades) {
      const upgBox = document.createElement('div');
      upgBox.className = 'settings-row';
      upgBox.style.cssText = 'flex-direction:column; align-items:stretch; gap:8px;';

      if (lvl >= 3) {
        upgBox.innerHTML = `<div class="s-label">★ Max Level Reached</div><div class="s-sub">This building is fully upgraded to Level 3!</div>`;
      } else {
        const cost = item.upgrades[lvl - 1];
        const canAfford = state.coins >= cost.coins && state.wood >= cost.wood && state.flowers >= cost.flowers;
        upgBox.innerHTML = `
          <div class="s-label">Upgrade to Level ${lvl + 1}</div>
          <div class="s-sub">Perk: <b>${cost.perk}</b></div>
          <div class="s-sub">Cost: <b>${cost.coins}</b> coins • <b>${cost.wood}</b> wood • <b>${cost.flowers}</b> flowers</div>
        `;
        const upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'item-action-btn ' + (canAfford ? 'gold' : 'cant-afford');
        upBtn.style.cssText = 'justify-content:center;';
        upBtn.textContent = canAfford ? `Upgrade to Lv.${lvl + 1}` : 'Not Enough Resources';
        upBtn.addEventListener('click', () => {
          if (!canAfford) {
            AudioFX.invalid();
            const missing = [];
            if (state.coins < cost.coins) missing.push(`${cost.coins - state.coins} coins`);
            if (state.wood < cost.wood) missing.push(`${cost.wood - state.wood} wood`);
            if (state.flowers < cost.flowers) missing.push(`${cost.flowers - state.flowers} flowers`);
            showToast(`Need ${missing.join(', ')} more!`);
            return;
          }
          const oldLvl = lvl;
          const newLvl = lvl + 1;
          state.coins -= cost.coins;
          state.wood -= cost.wood;
          state.flowers -= cost.flowers;
          if (activeInst) activeInst.level = newLvl;
          state.buildingLevels[item.id] = Math.max(state.buildingLevels[item.id] || 1, newLvl);
          state.popInAnims[item.id] = 1;
          for (let k = 0; k < 8; k++) {
            const ang = (k / 8) * Math.PI * 2;
            spawnSparkle(item.village.x + Math.cos(ang) * 58, item.village.y - 46 + Math.sin(ang) * 42, 1.2);
          }
          AudioFX.levelWin();
          saveNow();
          showUpgradeShowcase(item, oldLvl, newLvl, cost.perk);
        });
        upgBox.appendChild(upBtn);

        // Optional rewarded video for +50% extra upgrade materials (one-time per building level)
        const bonusTxId = `upg-bonus-${item.id}-lv${lvl}-${activeInst ? activeInst.uid : 0}`;
        if (RewardedAdManager.isSupported() && !RewardedAdManager.hasClaimedTx(bonusTxId)) {
          const bCoins = Math.ceil(cost.coins * 0.5);
          const bWood = Math.ceil(cost.wood * 0.5);
          const bFlowers = Math.ceil(cost.flowers * 0.5);
          const bonusBtn = document.createElement('button');
          bonusBtn.type = 'button';
          bonusBtn.className = 'item-action-btn';
          bonusBtn.style.cssText = 'justify-content:center; width:100%; font-size:13px;';
          bonusBtn.textContent = `🎬 Watch Ad – Bonus Materials`;
          bonusBtn.addEventListener('click', () => {
            if (RewardedAdManager.isBusy()) return;
            bonusBtn.disabled = true;
            bonusBtn.textContent = '🎬 Loading...';
            RewardedAdManager.request('upgrade_materials_50', bonusTxId, {
              onRewarded: () => {
                state.coins += bCoins;
                state.wood += bWood;
                state.flowers += bFlowers;
                state.topBarPop.coins = 1;
                state.topBarPop.wood = 1;
                state.topBarPop.flowers = 1;
                saveNow();
                AudioFX.buy();
                showToast(`+${bCoins}c +${bWood}w +${bFlowers}f materials!`);
                openBuildingModal(item.id, activeInst);
              },
              onFailedOrCancelled: () => {
                bonusBtn.disabled = false;
                bonusBtn.textContent = `🎬 Watch Ad – Bonus Materials`;
              },
            });
          });
          upgBox.appendChild(bonusBtn);
        }
      }
      scroll.appendChild(upgBox);
    }
  }

  // Before / After visual upgrade popup + "Village Complete!" celebration when all 5 reach Lv.3
  function showUpgradeShowcase(item, oldLvl, newLvl, perkText) {
    const { scroll } = makePopupShell(`${item.name} Upgraded!`, () => {
      state.modal = null;
      clearOverlayDOM();
      if (isVillageComplete() && !state.villageCompleteSeen) {
        state.villageCompleteSeen = true;
        saveNow();
        showVillageCompletePopup();
      }
    });

    const compare = document.createElement('div');
    compare.style.cssText = 'display:grid; grid-template-columns:1fr auto 1fr; align-items:center; gap:8px; padding:8px 0;';

    const makeBox = (label, sz, extra) => {
      const box = document.createElement('div');
      box.style.cssText = 'background:#fff8e8; border:2.5px solid #b57332; border-radius:14px; padding:10px 6px; display:flex; flex-direction:column; align-items:center; gap:4px;';
      box.appendChild(createSpriteCanvas(item.sprite, sz));
      const t = document.createElement('div');
      t.style.cssText = 'font-size:13px; font-weight:900; color:#4b2410;';
      t.textContent = label;
      box.appendChild(t);
      if (extra) {
        const s = document.createElement('div');
        s.style.cssText = 'font-size:12px; font-weight:800; color:#7c4d24; text-align:center;';
        s.textContent = extra;
        box.appendChild(s);
      }
      return box;
    };

    const arrow = document.createElement('div');
    arrow.style.cssText = 'font-size:22px; font-weight:900; color:#8f5605;';
    arrow.textContent = '→';

    compare.append(
      makeBox(`Before • Lv.${oldLvl}`, oldLvl === 1 ? 58 : 66, oldLvl === 1 ? 'Base look' : 'Yard decor'),
      arrow,
      makeBox(newLvl === 3 ? 'After • Lv.3 ★' : `After • Lv.${newLvl}`, newLvl === 3 ? 82 : 72, newLvl === 3 ? 'Glow + Sparkles + Duo' : 'Fence + Flowers + Lantern')
    );
    scroll.appendChild(compare);

    const perk = document.createElement('div');
    perk.className = 'settings-row';
    perk.innerHTML = `<div><div class="s-label">New Upgrade Perk</div><div class="s-sub">${perkText}</div></div>`;
    scroll.appendChild(perk);

    // Optional Rewarded Ad button (shown only when platform supports rewarded ads & off 5-min cooldown)
    const canShowUpgradeAd = PG.isRewardedSupported() && (Date.now() - PG.lastUpgradeAdAt >= UPGRADE_AD_COOLDOWN_MS);
    if (canShowUpgradeAd) {
      let upgradeRewardClaimed = false;
      const adBtn = document.createElement('button');
      adBtn.type = 'button';
      adBtn.className = 'item-action-btn gold';
      adBtn.style.cssText = 'justify-content:center; width:100%; margin-top:4px;';
      adBtn.textContent = '🎬 Watch ad for 50 coins';
      adBtn.addEventListener('click', () => {
        if (upgradeRewardClaimed || PG.adInProgress) return;
        adBtn.disabled = true;
        adBtn.textContent = '🎬 Loading ad...';
        PG.showRewarded(
          'upgrade_bonus_50',
          () => {
            if (!upgradeRewardClaimed) {
              upgradeRewardClaimed = true;
              PG.lastUpgradeAdAt = Date.now();
              state.coins += 50;
              saveNow();
              AudioFX.buy();
              showToast('+50 bonus coins!');
            }
            adBtn.className = 'item-action-btn owned';
            adBtn.textContent = 'Claimed +50 Coins ✓';
          },
          () => {
            adBtn.disabled = false;
            adBtn.textContent = '🎬 Watch ad for 50 coins';
          }
        );
      });
      scroll.appendChild(adBtn);
    }

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'item-action-btn gold';
    okBtn.style.cssText = 'justify-content:center; width:100%;';
    okBtn.textContent = 'View in Village';
    okBtn.addEventListener('click', () => {
      AudioFX.click();
      state.villageArea = 1;
      state.screen = 'village';
      state.modal = null;
      clearOverlayDOM();
      if (isVillageComplete() && !state.villageCompleteSeen) {
        state.villageCompleteSeen = true;
        saveNow();
        showVillageCompletePopup();
      }
    });
    scroll.appendChild(okBtn);
  }

  function showVillageCompletePopup() {
    const { scroll } = makePopupShell('Village Complete! ★', () => {
      state.modal = null;
      clearOverlayDOM();
    });

    const hero = document.createElement('div');
    hero.style.cssText = 'display:flex; flex-direction:column; align-items:center; gap:8px; padding:8px 0; text-align:center;';
    hero.appendChild(createSpriteCanvas('icon_gift', 96));
    const msg = document.createElement('div');
    msg.style.cssText = 'font-size:15px; font-weight:900; color:#4b2410;';
    msg.textContent = 'Every building reached Level 3!';
    const sub = document.createElement('div');
    sub.style.cssText = 'font-size:13px; font-weight:800; color:#6b3b19;';
    sub.textContent = 'Unlocked: Snowy Meadow ❄, Winter Shop & Weekly Goals!';
    hero.append(msg, sub);
    scroll.appendChild(hero);

    const goBtn = document.createElement('button');
    goBtn.type = 'button';
    goBtn.className = 'item-action-btn';
    goBtn.style.cssText = 'justify-content:center; width:100%;';
    goBtn.textContent = 'Visit Snowy Meadow ❄';
    goBtn.addEventListener('click', () => {
      AudioFX.levelWin();
      state.villageArea = 3;
      state.screen = 'village';
      state.modal = null;
      clearOverlayDOM();
      saveNow();
    });
    scroll.appendChild(goBtn);
  }

  function openWinterShop() {
    state.modal = 'winterShop';
    const { scroll } = makePopupShell('Winter Shop ❄', () => {
      state.modal = null;
      clearOverlayDOM();
    });

    WINTER_ITEMS.forEach(item => {
      const owned = state.winterOwned.includes(item.id);
      const canAfford = state.coins >= item.cost;
      const card = document.createElement('div');
      card.className = 'item-card';
      const thumb = document.createElement('div');
      thumb.className = 'item-thumb';
      thumb.style.background = '#dceeff';
      thumb.appendChild(createSpriteCanvas(item.sprite, 58));
      const info = document.createElement('div');
      info.className = 'item-info';
      info.innerHTML = `<div class="item-name">${item.name}</div><div class="item-desc">${item.desc}</div>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'item-action-btn ' + (owned ? 'owned' : canAfford ? '' : 'cant-afford');
      btn.textContent = owned ? 'Placed ✓' : `${item.cost} 🪙`;
      if (!owned) {
        btn.addEventListener('click', () => {
          if (state.coins < item.cost) {
            AudioFX.invalid();
            showToast(`Not enough coins! Need ${item.cost - state.coins} more.`);
            return;
          }
          state.coins -= item.cost;
          state.winterOwned.push(item.id);
          AudioFX.buy();
          saveNow();
          showToast(`${item.name} placed in Snowy Meadow!`);
          openWinterShop();
        });
      }
      card.append(thumb, info, btn);
      scroll.appendChild(card);
    });
  }

  function openWeeklyGoals() {
    state.modal = 'weekly';
    const wk = ensureWeekly();
    const { scroll } = makePopupShell(`Weekly Goals`, () => {
      state.modal = null;
      clearOverlayDOM();
    });

    const goals = [
      { id: 'w_lines',  title: 'Clear 12 lines',    cur: wk.lines,  target: 12, reward: 120 },
      { id: 'w_blocks', title: 'Place 30 blocks',   cur: wk.blocks, target: 30, reward: 100 },
      { id: 'w_levels', title: 'Complete 3 levels', cur: wk.levels, target: 3,  reward: 150 },
    ];

    const wkLabel = document.createElement('div');
    wkLabel.style.cssText = 'font-size:12px; font-weight:800; color:#7c4d24; text-align:center; margin-bottom:2px;';
    wkLabel.textContent = `Week ${wk.key} • Rewards reset weekly`;
    scroll.appendChild(wkLabel);

    goals.forEach(g => {
      const done = g.cur >= g.target;
      const claimed = Boolean(wk.claimed[g.id]);
      const row = document.createElement('div');
      row.className = 'settings-row';
      row.innerHTML = `<div><div class="s-label">${g.title}</div><div class="s-sub">${Math.min(g.cur, g.target)} / ${g.target}  •  Reward: +${g.reward} coins</div></div>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'item-action-btn ' + (claimed ? 'owned' : done ? 'gold' : 'cant-afford');
      btn.textContent = claimed ? 'Claimed ✓' : done ? `Claim +${g.reward}` : 'In Progress';
      if (done && !claimed) {
        btn.addEventListener('click', () => {
          wk.claimed[g.id] = true;
          state.coins += g.reward;
          AudioFX.levelWin();
          saveNow();
          showToast(`Claimed +${g.reward} coins!`);
          openWeeklyGoals();
        });
      }
      row.appendChild(btn);
      scroll.appendChild(row);
    });
  }

  function openDailyGiftModal(justClaimedReward = null) {
    state.modal = 'dailyGift';
    const { scroll } = makePopupShell('Daily Gift', () => {
      state.modal = null;
      clearOverlayDOM('dailyGiftClose');
    });

    const todayKey = getTodayKey();
    const g = normalizeDailyGift(state.dailyGift);
    state.dailyGift = g;
    const ready = canClaimDailyGift(todayKey);
    const currentDay = g.day; // Next reward day to claim (1..7)
    const todayReward = DAILY_GIFT_REWARDS[currentDay - 1];

    // Hero section with reward animation when just claimed
    const hero = document.createElement('div');
    hero.style.cssText = 'display:flex; flex-direction:column; align-items:center; gap:6px; padding:6px 0 10px;';
    const giftWrap = document.createElement('div');
    giftWrap.style.cssText = 'display:flex; align-items:center; justify-content:center; transition:transform 0.28s cubic-bezier(0.22,1.5,0.45,1);';
    giftWrap.appendChild(createSpriteCanvas(justClaimedReward ? justClaimedReward.sprite : 'icon_gift', 84));
    if (justClaimedReward) {
      giftWrap.style.transform = 'scale(1.22)';
      requestAnimationFrame(() => {
        setTimeout(() => { giftWrap.style.transform = 'scale(1)'; }, 260);
      });
    }
    hero.appendChild(giftWrap);

    const headline = document.createElement('div');
    headline.style.cssText = 'font-size:18px; font-weight:900; color:#4b2410; text-align:center;';
    if (justClaimedReward) {
      headline.textContent = `Day ${justClaimedReward.day} Claimed!`;
    } else if (ready) {
      headline.textContent = `Day ${currentDay} Gift Ready!`;
    } else {
      headline.textContent = 'Come back tomorrow';
    }
    hero.appendChild(headline);

    const sub = document.createElement('div');
    sub.style.cssText = 'font-size:14px; font-weight:800; color:#7c4d24; text-align:center;';
    if (justClaimedReward) {
      sub.textContent = `+${justClaimedReward.label}`;
    } else if (ready) {
      sub.textContent = todayReward.label;
    } else {
      sub.textContent = `Next gift: Day ${currentDay} (${todayReward.label})`;
    }
    hero.appendChild(sub);

    if (justClaimedReward) {
      const comeBack = document.createElement('div');
      comeBack.style.cssText = 'font-size:13px; font-weight:800; color:#5c3416; margin-top:2px;';
      comeBack.textContent = 'Come back tomorrow';
      hero.appendChild(comeBack);
    }

    scroll.appendChild(hero);

    // 7-day reward cycle strip
    const grid = document.createElement('div');
    grid.style.cssText = 'display:grid; grid-template-columns:repeat(4,1fr); gap:6px; margin-bottom:12px;';
    DAILY_GIFT_REWARDS.forEach(r => {
      const isCurrent = ready && r.day === currentDay;
      const isClaimedInCycle = r.day < currentDay || (!ready && r.day === currentDay - 1) || (!ready && currentDay === 1 && r.day === 7 && g.totalClaimed > 0);
      const cell = document.createElement('div');
      const bg = isCurrent ? '#fff2b2' : isClaimedInCycle ? '#e8f5d6' : '#fff8e8';
      const border = isCurrent ? '#e67700' : isClaimedInCycle ? '#5c940d' : '#c38c4c';
      cell.style.cssText = `background:${bg}; border:2.5px solid ${border}; border-radius:12px; padding:6px 4px; display:flex; flex-direction:column; align-items:center; gap:2px;` + (r.day === 7 ? ' grid-column:span 2;' : '');
      const dLbl = document.createElement('div');
      dLbl.style.cssText = 'font-size:12px; font-weight:900; color:#4b2410;';
      dLbl.textContent = `Day ${r.day}${isClaimedInCycle ? ' ✓' : ''}`;
      cell.appendChild(dLbl);
      cell.appendChild(createSpriteCanvas(r.sprite, 36));
      const rLbl = document.createElement('div');
      rLbl.style.cssText = 'font-size:11px; font-weight:800; color:#6b3b19; text-align:center; line-height:1.15;';
      rLbl.textContent = r.day === 7 ? '700🪙 + Gift' : `${r.coins}🪙`;
      cell.appendChild(rLbl);
      grid.appendChild(cell);
    });
    scroll.appendChild(grid);

    if (ready) {
      let claiming = false;
      const grantDailyReward = (multiplier) => {
        const nowKey = getTodayKey();
        if (!canClaimDailyGift(nowKey)) {
          openDailyGiftModal();
          return;
        }
        const gPrev = normalizeDailyGift(state.dailyGift);
        const claimedDay = gPrev.day;
        const base = DAILY_GIFT_REWARDS[claimedDay - 1];
        const reward = {
          day: base.day,
          coins: base.coins * multiplier,
          wood: base.wood * multiplier,
          flowers: base.flowers * multiplier,
          sprite: base.sprite,
          label: multiplier === 2
            ? `${base.coins * 2} Coins${base.wood ? ` + ${base.wood * 2} Wood` : ''}${base.flowers ? ` + ${base.flowers * 2} Flowers` : ''} (2X!)`
            : base.label,
        };
        const history = Array.isArray(gPrev.history) ? gPrev.history.slice(-13) : [];
        history.push({ date: nowKey, day: claimedDay, multiplier, coins: reward.coins, wood: reward.wood, flowers: reward.flowers });
        // Update date & day BEFORE saving so fast taps/refreshes can never double-claim
        state.dailyGift = {
          lastClaimDate: nowKey,
          day: (claimedDay % 7) + 1,
          totalClaimed: (gPrev.totalClaimed || 0) + 1,
          history,
        };
        if (reward.coins) state.coins += reward.coins;
        if (reward.wood) state.wood += reward.wood;
        if (reward.flowers) state.flowers += reward.flowers;
        saveNow();
        AudioFX.levelWin();
        spawnSparkle(STAGE_W / 2, 320, 1.4);
        if (reward.coins) state.topBarPop.coins = 1;
        if (reward.wood) state.topBarPop.wood = 1;
        if (reward.flowers) state.topBarPop.flowers = 1;
        openDailyGiftModal(reward);
        showToast(`+${reward.label}!`);
      };

      const claimBtn = document.createElement('button');
      claimBtn.type = 'button';
      claimBtn.className = 'item-action-btn';
      claimBtn.style.cssText = 'width:100%; justify-content:center; font-size:16px;';
      claimBtn.textContent = 'Claim Reward';
      claimBtn.addEventListener('click', () => {
        if (claiming || RewardedAdManager.isBusy()) return;
        claiming = true;
        claimBtn.disabled = true;
        grantDailyReward(1);
      });
      scroll.appendChild(claimBtn);

      if (RewardedAdManager.isSupported()) {
        const doubleBtn = document.createElement('button');
        doubleBtn.type = 'button';
        doubleBtn.className = 'item-action-btn gold';
        doubleBtn.style.cssText = 'width:100%; justify-content:center; font-size:15px; margin-top:6px;';
        doubleBtn.textContent = '🎬 Watch Ad – Double Reward';
        doubleBtn.addEventListener('click', () => {
          if (claiming || RewardedAdManager.isBusy()) return;
          const nowKey = getTodayKey();
          if (!canClaimDailyGift(nowKey)) {
            openDailyGiftModal();
            return;
          }
          doubleBtn.disabled = true;
          doubleBtn.textContent = '🎬 Loading...';
          const txId = `daily-2x-${nowKey}`;
          RewardedAdManager.request('daily_2x', txId, {
            onRewarded: () => {
              claiming = true;
              claimBtn.disabled = true;
              grantDailyReward(2);
            },
            onFailedOrCancelled: () => {
              doubleBtn.disabled = false;
              doubleBtn.textContent = '🎬 Watch Ad – Double Reward';
            },
          });
        });
        scroll.appendChild(doubleBtn);
      }
    } else {
      const box = document.createElement('div');
      box.className = 'settings-row';
      box.style.cssText = 'justify-content:center; flex-direction:column; gap:2px; text-align:center;';
      const t1 = document.createElement('div');
      t1.className = 's-label';
      t1.textContent = 'Come back tomorrow';
      const cd = document.createElement('div');
      cd.style.cssText = 'font-size:20px; font-weight:900; color:#8f5605; font-variant-numeric:tabular-nums;';
      const updateCd = () => {
        if (canClaimDailyGift()) {
          stopDailyGiftCountdown();
          openDailyGiftModal();
          return;
        }
        cd.textContent = `Next gift in ${formatCountdown(getMsUntilMidnight())}`;
      };
      updateCd();
      stopDailyGiftCountdown();
      dailyGiftCountdownTimer = setInterval(updateCd, 1000);
      box.append(t1, cd);
      scroll.appendChild(box);
    }

    const note = document.createElement('div');
    note.style.cssText = 'font-size:11.5px; font-weight:700; color:#7c4d24; text-align:center; margin-top:8px;';
    note.textContent = 'Missing a day never resets your 7-day cycle!';
    scroll.appendChild(note);
  }

  function openCollection() {
    state.modal = 'collection';
    const { scroll } = makePopupShell('Collection', () => {
      state.modal = null;
      clearOverlayDOM();
    });

    // Stats strip
    const stats = document.createElement('div');
    stats.className = 'stats-strip';
    stats.innerHTML = `
      <div class="stat-pill"><div class="st-val">${state.levelsCompleted}</div><div class="st-lbl">Quests</div></div>
      <div class="stat-pill"><div class="st-val">${state.totalLines}</div><div class="st-lbl">Lines</div></div>
      <div class="stat-pill"><div class="st-val">${state.bestScore}</div><div class="st-lbl">Best</div></div>
    `;
    scroll.appendChild(stats);

    const addSection = (heading, entries) => {
      const h = document.createElement('div');
      h.className = 'collection-section-title';
      h.textContent = heading;
      scroll.appendChild(h);

      const grid = document.createElement('div');
      grid.className = 'collection-grid';
      entries.forEach(e => {
        const tile = document.createElement('div');
        tile.className = 'collection-tile' + (e.unlocked ? '' : ' locked');
        tile.appendChild(createSpriteCanvas(e.sprite, 54));
        const lbl = document.createElement('div');
        lbl.className = 'c-label';
        lbl.textContent = e.label;
        const cnt = document.createElement('div');
        cnt.className = 'c-count';
        cnt.textContent = e.sub;
        tile.append(lbl, cnt);
        if (e.onClick) {
          tile.style.cursor = 'pointer';
          tile.style.borderColor = '#e67700';
          tile.addEventListener('click', () => {
            AudioFX.click();
            e.onClick();
          });
        }
        grid.appendChild(tile);
      });
      scroll.appendChild(grid);
    };

    addSection('Villagers', [
      { sprite: 'fox_happy', label: 'Fox', sub: 'Unlocked', unlocked: true },
      { sprite: 'bunny_happy', label: 'Bunny', sub: 'Unlocked', unlocked: true },
      { sprite: 'bear_happy', label: 'Bear', sub: 'Unlocked', unlocked: true },
    ]);

    addSection('Resources & Tiles', [
      { sprite: 'icon_flower', label: 'Flowers', sub: `${state.flowers}`, unlocked: true },
      { sprite: 'icon_wood', label: 'Wood', sub: `${state.wood}`, unlocked: true },
      { sprite: 'tile_meal', label: 'Chicken', sub: `${state.apples}`, unlocked: true },
      { sprite: 'icon_coin', label: 'Coins', sub: `${state.coins}`, unlocked: true },
      { sprite: 'tile_meal', label: 'Chicken Tile', sub: 'Collected', unlocked: state.apples > 0 },
      { sprite: 'icon_gift', label: 'Daily Gift', sub: canClaimDailyGift() ? 'Ready!' : `Day ${normalizeDailyGift(state.dailyGift).day}/7`, unlocked: true, onClick: openDailyGiftModal },
    ]);

    addSection('Buildings & Decor', SHOP_ITEMS.map(item => ({
      sprite: item.sprite,
      label: item.name,
      sub: state.owned.includes(item.id) ? 'Owned ✓' : `${item.cost} coins`,
      unlocked: state.owned.includes(item.id),
    })));
  }

  function openSettings(keepConfirmReset = false) {
    const showConfirm = Boolean(keepConfirmReset && state.confirmReset);
    state.modal = 'settings';
    const { scroll } = makePopupShell('Settings', () => {
      state.modal = null;
      clearOverlayDOM();
    });
    state.confirmReset = showConfirm;

    // Music toggle row (above Sound Effects)
    const musicRow = document.createElement('div');
    musicRow.className = 'settings-row';
    musicRow.innerHTML = `<div><div class="s-label">Music</div><div class="s-sub">Soft looping cozy tune</div></div>`;
    const musicBtn = document.createElement('button');
    musicBtn.type = 'button';
    musicBtn.className = 'item-action-btn ' + (state.musicMuted ? 'cant-afford' : '');
    musicBtn.textContent = state.musicMuted ? 'Music Off 🔇' : 'Music On 🎵';
    musicBtn.addEventListener('click', () => {
      toggleMusic();
      openSettings();
    });
    musicRow.appendChild(musicBtn);
    scroll.appendChild(musicRow);

    // Sound Effects toggle row
    const soundRow = document.createElement('div');
    soundRow.className = 'settings-row';
    soundRow.innerHTML = `<div><div class="s-label">Sound Effects</div><div class="s-sub">Cozy Web Audio chimes</div></div>`;
    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'item-action-btn ' + (state.muted ? 'cant-afford' : '');
    muteBtn.textContent = state.muted ? 'Sound Off 🔇' : 'Sound On 🔊';
    muteBtn.addEventListener('click', () => {
      toggleMute();
      openSettings();
    });
    soundRow.appendChild(muteBtn);
    scroll.appendChild(soundRow);

    // Home navigation row
    const homeRow = document.createElement('div');
    homeRow.className = 'settings-row';
    homeRow.innerHTML = `<div><div class="s-label">Main Menu</div><div class="s-sub">Progress saves automatically</div></div>`;
    const homeBtn = document.createElement('button');
    homeBtn.type = 'button';
    homeBtn.className = 'item-action-btn gold';
    homeBtn.textContent = 'Home';
    homeBtn.addEventListener('click', () => {
      AudioFX.click();
      state.screen = 'home';
      state.modal = null;
      clearOverlayDOM();
      saveNow();
    });
    homeRow.appendChild(homeBtn);
    scroll.appendChild(homeRow);

    // Reset progress row with clear "Are you sure?" confirmation
    const resetRow = document.createElement('div');
    resetRow.className = 'settings-row';
    if (!state.confirmReset) {
      resetRow.innerHTML = `<div><div class="s-label">Reset Progress</div><div class="s-sub">Clears saved coins, village & stats</div></div>`;
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'item-action-btn danger';
      resetBtn.textContent = 'Reset';
      resetBtn.addEventListener('click', () => {
        AudioFX.click();
        state.confirmReset = true;
        openSettings(true);
      });
      resetRow.appendChild(resetBtn);
    } else {
      resetRow.style.cssText = 'flex-direction:column; align-items:stretch; gap:8px;';
      resetRow.innerHTML = `<div><div class="s-label">Are you sure?</div><div class="s-sub">This will erase all saved coins, village & stats.</div></div>`;
      const btnRow = document.createElement('div');
      btnRow.style.cssText = 'display:flex; gap:8px;';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'item-action-btn gold';
      cancelBtn.style.cssText = 'flex:1; justify-content:center;';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => {
        AudioFX.click();
        state.confirmReset = false;
        openSettings();
      });
      const yesBtn = document.createElement('button');
      yesBtn.type = 'button';
      yesBtn.className = 'item-action-btn danger';
      yesBtn.style.cssText = 'flex:1; justify-content:center;';
      yesBtn.textContent = 'Yes, Reset';
      yesBtn.addEventListener('click', () => {
        PG.storageDelete(SAVE_KEY);
        localStorage.removeItem(SAVE_KEY);
        const fresh = defaultSave();
        Object.assign(state, fresh, {
          board: createEmptyBoard(),
          tray: [null, null, null],
          quest: null,
          screen: 'home',
          modal: null,
          confirmReset: false,
        });
        AudioFX.stopMusic();
        AudioFX.click();
        clearOverlayDOM();
        showToast('Progress reset');
      });
      btnRow.append(cancelBtn, yesBtn);
      resetRow.appendChild(btnRow);
    }
    scroll.appendChild(resetRow);

    // Game stats summary
    const stats = document.createElement('div');
    stats.className = 'stats-strip';
    stats.innerHTML = `
      <div class="stat-pill"><div class="st-val">${state.level}</div><div class="st-lbl">Level</div></div>
      <div class="stat-pill"><div class="st-val">${state.totalBlocks}</div><div class="st-lbl">Blocks</div></div>
      <div class="stat-pill"><div class="st-val">${state.owned.length}/${SHOP_ITEMS.length}</div><div class="st-lbl">Village</div></div>
    `;
    scroll.appendChild(stats);
  }

  function renderLevelCompleteOverlay() {
    const vDef = VILLAGERS[state.quest?.villager || 'fox'];
    let rewardedClaimed = false;
    const goNextLevel = () => {
      const proceed = () => {
        state.modal = null;
        clearOverlayDOM();
        startClassicGame(true);
      };
      // Interstitial at natural break (level complete -> next level); Bridge manages pacing
      if (!rewardedClaimed) {
        PG.showInterstitial('level_completed', proceed);
      } else {
        proceed();
      }
    };

    const { scroll } = makePopupShell(
      state.mode === 'daily' ? 'Daily Complete!' : 'Level Complete!',
      () => {
        goNextLevel();
      },
      false
    );

    const hero = document.createElement('div');
    hero.style.cssText = 'display:flex; flex-direction:column; align-items:center; gap:8px; padding:6px 0;';
    hero.appendChild(createSpriteCanvas(vDef.happy, 118));

    const msg = document.createElement('div');
    msg.style.cssText = 'font-size:17px; font-weight:900; color:#4b2410; text-align:center;';
    msg.textContent = `${vDef.name} is delighted!`;
    hero.appendChild(msg);
    scroll.appendChild(hero);

    const rewards = document.createElement('div');
    rewards.className = 'stats-strip';
    rewards.innerHTML = `
      <div class="stat-pill"><div class="st-val">+${state.lastReward.coins}</div><div class="st-lbl">Coins</div></div>
      <div class="stat-pill"><div class="st-val">+${state.lastReward.flowers}</div><div class="st-lbl">Flowers</div></div>
      <div class="stat-pill"><div class="st-val">+${state.lastReward.wood}</div><div class="st-lbl">Wood</div></div>
    `;
    scroll.appendChild(rewards);

    if ((state.lastReward.decorBonus || 0) > 0 || (state.lastReward.bridgeBonus || 0) > 0) {
      const bNote = document.createElement('div');
      bNote.style.cssText = 'font-size:12px; font-weight:800; color:#6b3b19; text-align:center; background:#f5e2ba; border:2px solid #c38c4c; border-radius:10px; padding:6px;';
      const parts = [];
      if (state.lastReward.decorBonus > 0) parts.push(`Decor Bonus +${state.lastReward.decorBonus}🪙`);
      if (state.lastReward.bridgeBonus > 0) parts.push(`Area 2 Bonus +${state.lastReward.bridgeBonus}🪙`);
      bNote.textContent = `Includes: ${parts.join(' • ')}`;
      scroll.appendChild(bNote);
    }

    // Optional Rewarded Ad button: double level rewards (only when platform supports rewarded ads)
    const levelTxId = `level-2x-${state.levelsCompleted}-${state.mode}`;
    if (RewardedAdManager.isSupported() && !RewardedAdManager.hasClaimedTx(levelTxId)) {
      const adBtn = document.createElement('button');
      adBtn.type = 'button';
      adBtn.className = 'item-action-btn gold';
      adBtn.style.cssText = 'width:100%; justify-content:center; margin-top:4px;';
      adBtn.textContent = '🎬 Watch Ad – Double Rewards';
      adBtn.addEventListener('click', () => {
        if (rewardedClaimed || RewardedAdManager.isBusy()) return;
        adBtn.disabled = true;
        adBtn.textContent = '🎬 Loading ad...';
        RewardedAdManager.request('level_double', levelTxId, {
          onRewarded: () => {
            if (!rewardedClaimed) {
              rewardedClaimed = true;
              const ec = state.lastReward.coins || 0;
              const ef = state.lastReward.flowers || 0;
              const ew = state.lastReward.wood || 0;
              state.coins += ec;
              state.flowers += ef;
              state.wood += ew;
              state.lastReward.coins = ec * 2;
              state.lastReward.flowers = ef * 2;
              state.lastReward.wood = ew * 2;
              saveNow();
              AudioFX.buy();
              showToast(`Doubled! +${ec}c +${ef}f +${ew}w`);
              rewards.innerHTML = `
                <div class="stat-pill"><div class="st-val">+${state.lastReward.coins}</div><div class="st-lbl">Coins</div></div>
                <div class="stat-pill"><div class="st-val">+${state.lastReward.flowers}</div><div class="st-lbl">Flowers</div></div>
                <div class="stat-pill"><div class="st-val">+${state.lastReward.wood}</div><div class="st-lbl">Wood</div></div>
              `;
            }
            adBtn.className = 'item-action-btn owned';
            adBtn.textContent = 'Rewards Doubled (2X) ✓';
          },
          onFailedOrCancelled: () => {
            adBtn.disabled = false;
            adBtn.textContent = '🎬 Watch Ad – Double Rewards';
          },
        });
      });
      scroll.appendChild(adBtn);
    }

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex; gap:8px; margin-top:6px;';
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'item-action-btn';
    nextBtn.style.flex = '1';
    nextBtn.style.justifyContent = 'center';
    nextBtn.textContent = state.mode === 'daily' ? 'Play Classic' : 'Next Level';
    nextBtn.addEventListener('click', () => {
      AudioFX.click();
      goNextLevel();
    });

    const villageBtn = document.createElement('button');
    villageBtn.type = 'button';
    villageBtn.className = 'item-action-btn gold';
    villageBtn.style.flex = '1';
    villageBtn.style.justifyContent = 'center';
    villageBtn.textContent = 'Visit Village';
    villageBtn.addEventListener('click', () => {
      AudioFX.click();
      state.modal = null;
      state.screen = 'village';
      clearOverlayDOM();
    });

    btnRow.append(nextBtn, villageBtn);
    scroll.appendChild(btnRow);
  }

  function renderBoardFullOverlay() {
    PG.boardFullCount += 1;
    const isEligibleForInterstitial = PG.boardFullCount >= 2;
    let retrying = false;
    const vDef = VILLAGERS[state.quest?.villager || 'fox'];
    const { scroll } = makePopupShell('Board Full', () => {
      state.modal = null;
      clearOverlayDOM();
      if (state.mode === 'daily') startDailyGame();
      else startClassicGame(true);
    }, false);

    const hero = document.createElement('div');
    hero.style.cssText = 'display:flex; flex-direction:column; align-items:center; gap:8px; padding:6px 0;';
    hero.appendChild(createSpriteCanvas(vDef.sad, 114));

    const msg = document.createElement('div');
    msg.style.cssText = 'font-size:15px; font-weight:800; color:#6b3b19; text-align:center;';
    msg.textContent = 'No tray block can fit right now.';
    hero.appendChild(msg);
    scroll.appendChild(hero);

    const stats = document.createElement('div');
    stats.className = 'stats-strip';
    stats.innerHTML = `
      <div class="stat-pill"><div class="st-val">${state.score}</div><div class="st-lbl">Score</div></div>
      <div class="stat-pill"><div class="st-val">${state.quest ? state.quest.current + '/' + state.quest.target : '-'}</div><div class="st-lbl">Quest</div></div>
      <div class="stat-pill"><div class="st-val">${state.bestScore}</div><div class="st-lbl">Best</div></div>
    `;
    scroll.appendChild(stats);

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex; gap:8px; margin-top:6px;';
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'item-action-btn';
    retryBtn.style.flex = '1';
    retryBtn.style.justifyContent = 'center';
    retryBtn.textContent = 'Try Again';
    retryBtn.addEventListener('click', () => {
      if (retrying || PG.adInProgress) return;
      retrying = true;
      retryBtn.disabled = true;
      AudioFX.click();
      console.log('[ADS] Try Again clicked | boardFullCount:', PG.boardFullCount);
      let restarted = false;
      const restart = () => {
        if (restarted) return;
        restarted = true;
        console.log('[ADS] Puzzle restarted');
        state.modal = null;
        clearOverlayDOM();
        if (state.mode === 'daily') startDailyGame();
        else startClassicGame(true);
      };
      // First game-over: no ad. Second+ eligible game-over: let Playgama Bridge decide via its built-in delay.
      console.log('[ADS] Interstitial eligibility:', isEligibleForInterstitial, '| supported:', PG.isInterstitialSupported(), '| boardFullCount:', PG.boardFullCount, '| minDelay:', PG.bridge?.advertisement?.minimumDelayBetweenInterstitial);
      if (isEligibleForInterstitial) {
        PG.showInterstitial('board_full', restart);
      } else {
        restart();
      }
    });

    const homeBtn = document.createElement('button');
    homeBtn.type = 'button';
    homeBtn.className = 'item-action-btn gold';
    homeBtn.style.flex = '1';
    homeBtn.style.justifyContent = 'center';
    homeBtn.textContent = 'Home';
    homeBtn.addEventListener('click', () => {
      AudioFX.click();
      state.modal = null;
      state.screen = 'home';
      clearOverlayDOM();
    });

    btnRow.append(retryBtn, homeBtn);
    scroll.appendChild(btnRow);
  }

  // --------------------------------------------------------------------------
  // 13. POINTER INPUT (Drag & Drop + Buttons + Touch-friendly lift offset)
  // --------------------------------------------------------------------------
  const canvas = document.getElementById('game-canvas');
  const ctx = canvas.getContext('2d');

  const TAP_SLOP_SCREEN_PX = 12; // Movement under 12 screen px is treated as a tap, not a drag

  function getCanvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0, y: 0 };
    return {
      x: (e.clientX - rect.left) * (STAGE_W / rect.width),
      y: (e.clientY - rect.top) * (STAGE_H / rect.height),
    };
  }

  function computePreview(drag) {
    const tileSize = LAYOUT.cellW;
    const topLeftX = drag.x - (drag.block.cols * tileSize) / 2;
    const topLeftY = drag.y - (drag.block.rows * tileSize) / 2;
    const col = Math.round((topLeftX - LAYOUT.gridX) / LAYOUT.cellW);
    const row = Math.round((topLeftY - LAYOUT.gridY) / LAYOUT.cellH);
    const valid = canPlace(drag.block, row, col);
    if (!valid) return { row, col, valid: false, clearRows: [], clearCols: [] };
    const { rows, cols } = getClearingLinesAfterPlace(drag.block, row, col);
    return { row, col, valid: true, clearRows: rows, clearCols: cols };
  }

  canvas.addEventListener('pointerdown', e => {
    if (state.modal) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    state.hasInteracted = true;
    AudioFX.unlock();
    if (!state.musicMuted && !PG.platformMuted && !PG.platformPaused) AudioFX.startMusic();
    const pos = getCanvasPos(e);
    try { canvas.setPointerCapture(e.pointerId); } catch {}

    // Check tray drag & Barn hold slot drag during gameplay
    if (state.screen === 'game') {
      const tm = getTrayMetrics();
      for (let i = 0; i < 3; i++) {
        const block = state.tray[i];
        if (!block) continue;
        const slot = tm.slots[i];
        if (pos.x >= slot.x - 8 && pos.x <= slot.x + slot.w + 8 && pos.y >= slot.y - 8 && pos.y <= slot.y + slot.h + 8) {
          const liftOffset = e.pointerType === 'touch' ? 76 : 36;
          state.drag = {
            slotIdx: i,
            fromHold: false,
            block,
            x: pos.x,
            y: pos.y - liftOffset,
            liftOffset,
            preview: null,
          };
          state.drag.preview = computePreview(state.drag);
          AudioFX.lift();
          return;
        }
      }
      if (tm.hasBarn && state.heldBlock) {
        const hs = tm.holdSlot;
        if (pos.x >= hs.x - 6 && pos.x <= hs.x + hs.w + 6 && pos.y >= hs.y - 6 && pos.y <= hs.y + hs.h + 6) {
          const liftOffset = e.pointerType === 'touch' ? 76 : 36;
          state.drag = {
            slotIdx: -1,
            fromHold: true,
            block: state.heldBlock,
            x: pos.x,
            y: pos.y - liftOffset,
            liftOffset,
            preview: null,
          };
          state.drag.preview = computePreview(state.drag);
          AudioFX.lift();
          return;
        }
      }
    }

    // Check button hitboxes (reverse order = topmost first; exact visual hit preferred over expanded pad)
    let matchedHb = null;
    for (let i = state.hitboxes.length - 1; i >= 0; i--) {
      const hb = state.hitboxes[i];
      if (!hb.action) continue;
      if (pos.x >= hb.vx && pos.x <= hb.vx + hb.vw && pos.y >= hb.vy && pos.y <= hb.vy + hb.vh) {
        matchedHb = hb;
        break;
      }
    }
    if (!matchedHb) {
      for (let i = state.hitboxes.length - 1; i >= 0; i--) {
        const hb = state.hitboxes[i];
        if (!hb.action) continue;
        if (pos.x >= hb.x && pos.x <= hb.x + hb.w && pos.y >= hb.y && pos.y <= hb.y + hb.h) {
          matchedHb = hb;
          break;
        }
      }
    }
    if (matchedHb) {
      state.pressId = matchedHb.id;
      state.pressInfo = { id: matchedHb.id, pointerId: e.pointerId, cx: e.clientX, cy: e.clientY };
      return;
    }

    // 40x40 Village World: pan / pinch / placement / path paint / unlock plot!
    if (state.screen === 'village' && state.villageArea === 1) {
      state.cam.pointers[e.pointerId] = pos;
      const pts = Object.values(state.cam.pointers);
      if (pts.length === 2) {
        state.cam.pinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        state.cam.drag = null;
        return;
      }
      if (state.placing) {
        const wpos = screenToWorld(pos.x, pos.y);
        const t = worldToTile(wpos.x, wpos.y);
        state.placing.tx = t.tx - Math.floor(state.placing.w / 2);
        state.placing.ty = t.ty - Math.floor(state.placing.h / 2);
        state.cam.drag = { mode: 'place' };
        return;
      }
      if (state.editMode && ['fence', 'gate', 'path', 'water', 'erase'].includes(state.editTool)) {
        state.currentStroke = [];
        applyDrawToolAt(pos.x, pos.y, state.editTool);
        state.cam.drag = { mode: state.editTool };
        return;
      }
      state.cam.drag = {
        mode: 'pan',
        sx: pos.x, sy: pos.y,
        scx: e.clientX, scy: e.clientY,
        cx: state.cam.x, cy: state.cam.y,
        moved: false,
      };
    }
  });

  function canApplyDrawTool(tx, ty, tool) {
    if (!isWorldTileUnlocked(tx, ty)) return false;
    const w = ensureWorld();
    const key = `${tx},${ty}`;
    if (tool === 'erase') return true;
    const solidBuilding = w.placed.some(p => p.id !== 'bridge' && tx >= p.tx && tx < p.tx + p.w && ty >= p.ty && ty < p.ty + p.h);
    if (solidBuilding) return false;
    if (tool === 'water') return !w.water[key];
    if (tool === 'path') return !isWorldTileWater(tx, ty) && !w.paths[key];
    if (tool === 'fence' || tool === 'gate') {
      if (isWorldTileWater(tx, ty)) return false;
      const count = Object.keys(w.fences || {}).length;
      if (!w.fences[key] && count >= MAX_FENCES) return false;
      return w.fences[key] !== tool;
    }
    return false;
  }

  function applyDrawToolAt(sx, sy, tool) {
    const wpos = screenToWorld(sx, sy);
    const { tx, ty } = worldToTile(wpos.x, wpos.y);
    const valid = canApplyDrawTool(tx, ty, tool);
    state.drawPreview = { tx, ty, valid, tool };
    if (!valid) return;

    const w = ensureWorld();
    const key = `${tx},${ty}`;
    const stroke = state.currentStroke || [];
    const recordUndo = (layer, prevVal) => {
      if (!stroke.some(s => s.layer === layer && s.key === key)) {
        stroke.push({ layer, key, prev: prevVal });
      }
    };

    if (tool === 'erase') {
      let changed = false;
      if (w.fences && w.fences[key]) { recordUndo('fences', w.fences[key]); delete w.fences[key]; changed = true; }
      if (w.paths[key]) { recordUndo('paths', w.paths[key]); delete w.paths[key]; changed = true; }
      if (w.water[key]) { recordUndo('water', w.water[key]); delete w.water[key]; changed = true; }
      if (changed) saveNow();
    } else if (tool === 'fence' || tool === 'gate') {
      if (w.fences[key] === tool) return;
      recordUndo('fences', w.fences[key] || null);
      w.fences[key] = tool;
      saveNow();
    } else if (tool === 'water') {
      if (w.paths[key]) { recordUndo('paths', w.paths[key]); delete w.paths[key]; }
      recordUndo('water', w.water[key] || null);
      w.water[key] = true;
      saveNow();
    } else if (tool === 'path') {
      // Path building is FREE, matching Water and Fences!
      recordUndo('paths', w.paths[key] || null);
      w.paths[key] = true;
      saveNow();
    }
  }

  function undoLastStroke() {
    if (!state.undoStack.length) { AudioFX.invalid(); showToast('Nothing to undo!'); return; }
    const stroke = state.undoStack.pop();
    const w = ensureWorld();
    for (let i = stroke.length - 1; i >= 0; i--) {
      const { layer, key, prev } = stroke[i];
      if (!w[layer]) w[layer] = {};
      if (prev === null || prev === undefined) delete w[layer][key];
      else w[layer][key] = prev;
    }
    AudioFX.click();
    saveNow();
    showToast('Undid last change!');
  }

  canvas.addEventListener('wheel', e => {
    if (state.screen === 'village' && state.villageArea === 1 && !state.modal) {
      e.preventDefault();
      state.cam.zoom = Math.max(0.55, Math.min(1.8, state.cam.zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
      clampCamera();
    }
  }, { passive: false });

  canvas.addEventListener('pointermove', e => {
    if (state.drag) {
      const pos = getCanvasPos(e);
      state.drag.x = pos.x;
      state.drag.y = pos.y - state.drag.liftOffset;
      state.drag.preview = computePreview(state.drag);
      return;
    }
    if (state.screen === 'village' && state.villageArea === 1 && !state.modal) {
      const pos = getCanvasPos(e);
      if (state.cam.pointers[e.pointerId]) state.cam.pointers[e.pointerId] = pos;
      const pts = Object.values(state.cam.pointers);
      if (pts.length === 2 && state.cam.pinchDist) {
        // Two fingers ALWAYS cancel drawing & pan/zoom the map!
        state.drawPreview = null;
        const nd = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        state.cam.zoom = Math.max(0.55, Math.min(1.8, state.cam.zoom * (nd / state.cam.pinchDist)));
        state.cam.pinchDist = nd;
        clampCamera();
        return;
      }
      if (state.cam.drag) {
        if (state.cam.drag.mode === 'place' && state.placing) {
          const wpos = screenToWorld(pos.x, pos.y);
          const t = worldToTile(wpos.x, wpos.y);
          state.placing.tx = t.tx - Math.floor(state.placing.w / 2);
          state.placing.ty = t.ty - Math.floor(state.placing.h / 2);
        } else if (['fence', 'gate', 'path', 'water', 'erase'].includes(state.cam.drag.mode)) {
          applyDrawToolAt(pos.x, pos.y, state.cam.drag.mode);
        } else if (state.cam.drag.mode === 'pan') {
          const sdx = e.clientX - state.cam.drag.scx;
          const sdy = e.clientY - state.cam.drag.scy;
          if (Math.hypot(sdx, sdy) >= TAP_SLOP_SCREEN_PX) state.cam.drag.moved = true;
          if (state.cam.drag.moved) {
            const dx = pos.x - state.cam.drag.sx;
            const dy = pos.y - state.cam.drag.sy;
            state.cam.x = state.cam.drag.cx - dx / state.cam.zoom;
            state.cam.y = state.cam.drag.cy - dy / state.cam.zoom;
            clampCamera();
          }
        }
      }
    }
  });

  function endPointer(e) {
    // Always release camera pointer tracking so stale fingers never swallow Confirm/Cancel or Edit tools
    if (e && state.cam.pointers[e.pointerId]) delete state.cam.pointers[e.pointerId];
    if (Object.keys(state.cam.pointers).length < 2) state.cam.pinchDist = null;

    if (state.drag) {
      const d = state.drag;
      state.drag = null;

      // Drop tray block into Barn HOLD slot (swap if already holding one!)
      const tm = getTrayMetrics();
      if (!d.fromHold && tm.hasBarn) {
        const hs = tm.holdSlot;
        if (d.x >= hs.x - 12 && d.x <= hs.x + hs.w + 12 && d.y >= hs.y - 12 && d.y <= hs.y + hs.h + 12) {
          const prevHeld = state.heldBlock;
          state.heldBlock = d.block;
          state.tray[d.slotIdx] = prevHeld || null;
          AudioFX.snap();
          showToast(prevHeld ? 'Swapped with held block!' : 'Block stored in Barn!');
          if (state.tray.every(t => t === null)) spawnTray();
          saveNow();
          return;
        }
      }

      if (d.preview && d.preview.valid) {
        placeBlock(d.slotIdx, d.preview.row, d.preview.col, d.fromHold);
      } else {
        AudioFX.invalid();
      }
      return;
    }

    if (state.pressId) {
      const pos = getCanvasPos(e);
      const id = state.pressId;
      const pInfo = state.pressInfo;
      state.pressId = null;
      state.pressInfo = null;
      const hb = state.hitboxes.find(h => h.id === id);
      const moveScreen = pInfo ? Math.hypot(e.clientX - pInfo.cx, e.clientY - pInfo.cy) : 999;
      const inside = hb && pos.x >= hb.x && pos.x <= hb.x + hb.w && pos.y >= hb.y && pos.y <= hb.y + hb.h;
      // Treat movement under 12 screen px as a reliable tap (even if finger drifts slightly!)
      if (hb && hb.action && (inside || moveScreen < TAP_SLOP_SCREEN_PX)) {
        lastCanvasTapAt = Date.now();
        hb.action();
      }
      return;
    }

    if (state.cam.pointers[e.pointerId]) delete state.cam.pointers[e.pointerId];
    if (Object.keys(state.cam.pointers).length < 2) state.cam.pinchDist = null;

    if (state.cam.drag) {
      const d = state.cam.drag;
      state.cam.drag = null;
      state.drawPreview = null;
      if (state.currentStroke && state.currentStroke.length > 0) {
        state.undoStack.push(state.currentStroke);
        if (state.undoStack.length > 25) state.undoStack.shift();
      }
      state.currentStroke = null;
      if (state.screen === 'village' && state.villageArea === 1 && d.mode === 'pan' && !d.moved) {
        const pos = getCanvasPos(e);
        const wpos = screenToWorld(pos.x, pos.y);
        const { tx, ty } = worldToTile(wpos.x, wpos.y);
        const plotKey = getWorldPlotKey(tx, ty);
        const w = ensureWorld();

        // Tap locked outer plot to unlock with coins & wood
        if (!w.unlockedPlots.includes(plotKey)) {
          unlockLandPlot(plotKey);
          return;
        }

        // Check tap on placed item (passes specific copy instance for per-copy level & timer!)
        const hitItem = w.placed.find(p => tx >= p.tx && tx < p.tx + p.w && ty >= p.ty && ty < p.ty + p.h);
        if (hitItem) {
          AudioFX.click();
          if (state.editMode) state.selectedUid = hitItem.uid;
          else openBuildingModal(hitItem.id, hitItem);
          return;
        }

        // Check tap on walking actor
        const actors = ensureWorldActors();
        const hitActor = actors.find(a => Math.hypot(wpos.x - a.wx, wpos.y - 24 - a.wy) < 32);
        if (hitActor) {
          AudioFX.coin();
          openVillagerCard(hitActor.id);
          return;
        }

        state.selectedUid = null;
      }
    }
  }

  function cancelPointer(e) {
    if (e && state.cam.pointers[e.pointerId]) delete state.cam.pointers[e.pointerId];
    if (Object.keys(state.cam.pointers).length < 2) state.cam.pinchDist = null;
    state.pressId = null;
    state.pressInfo = null;
    state.drag = null;
    state.cam.drag = null;
    state.drawPreview = null;
    state.currentStroke = null;
  }

  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', cancelPointer);

  // Prevent mobile browsers from synthesizing delayed mouse/click events after canvas touches
  ['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(evtName => {
    canvas.addEventListener(evtName, e => {
      if (e.cancelable) e.preventDefault();
    }, { passive: false });
  });

  // Also absorb any stray synthetic click landing on the overlay backdrop/close immediately after a canvas tap
  uiLayer.addEventListener('click', e => {
    const sinceOpen = Date.now() - popupOpenedAt;
    const sinceTap = Date.now() - lastCanvasTapAt;
    if (sinceOpen < POPUP_OPEN_GUARD_MS || sinceTap < POPUP_OPEN_GUARD_MS) {
      const target = e.target;
      if (target && (target.classList?.contains('overlay-backdrop') || target.closest?.('.sprite-close-btn'))) {
        logPopup('BLOCKED_SYNTHETIC_CLICK', lastPopupTitle || 'popup', e.type);
        e.preventDefault();
        e.stopPropagation();
      }
    }
  }, true);

  function toggleMusic() {
    state.musicMuted = !state.musicMuted;
    state.hasInteracted = true;
    if (state.musicMuted) {
      AudioFX.stopMusic();
    } else {
      AudioFX.unlock();
      AudioFX.startMusic();
    }
    saveNow();
  }

  function toggleMute() {
    state.muted = !state.muted;
    saveNow();
    if (!state.muted) AudioFX.click();
  }

  // Pause background music when tab is hidden; resume when visible (if Music On & already interacted)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      AudioFX.stopMusic();
    } else if (state.hasInteracted && !state.musicMuted) {
      AudioFX.startMusic();
    }
  });

  // --------------------------------------------------------------------------
  // 14. MAIN 60 FPS GAME LOOP
  // --------------------------------------------------------------------------
  let lastTs = 0;

  function frame(ts) {
    const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 1 / 60;
    lastTs = ts;

    if (!PG.platformPaused && !PG.adInProgress) updateFX(dt);
    PG.syncGameplayState();

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, STAGE_W, STAGE_H);
    state.hitboxes = [];

    if (state.screen === 'home') renderHome(ctx);
    else if (state.screen === 'game') renderGame(ctx);
    else if (state.screen === 'village') renderVillage(ctx);

    requestAnimationFrame(frame);
  }

  // Boot: await Playgama Bridge init -> load/migrate save via Bridge Storage -> load assets -> send game_ready once
  initLeaves();
  (async () => {
    await PG.init();
    try {
      const bridgeRaw = await PG.storageGet(SAVE_KEY);
      const localRaw = localStorage.getItem(SAVE_KEY);
      if (bridgeRaw) {
        const parsed = typeof bridgeRaw === 'string' ? JSON.parse(bridgeRaw) : bridgeRaw;
        Object.assign(state, defaultSave(), parsed);
        state.dailyGift = normalizeDailyGift(state.dailyGift);
      } else if (localRaw) {
        // One-time migration from legacy localStorage save into Bridge Storage without losing progress
        const parsed = JSON.parse(localRaw);
        Object.assign(state, defaultSave(), parsed);
        state.dailyGift = normalizeDailyGift(state.dailyGift);
        PG.storageSet(SAVE_KEY, localRaw);
      }
    } catch {}
    PG.loadingStart();
    loadAllAssets(() => {
      PG.loadingStop();
      requestAnimationFrame(frame);
      PG.sendGameReadyOnce();
    });
  })();
})();
