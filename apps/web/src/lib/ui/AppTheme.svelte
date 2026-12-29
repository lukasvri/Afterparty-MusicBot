<style>
  :global {
    @font-face {
      font-family: Inter;
      src: url('/fonts/inter-latin-wght-normal.woff2') format('woff2');
      font-weight: 100 900;
      font-display: swap;
    }
    /* Arial with Inter's proportions, so text keeps its place when Inter arrives. */
    @font-face {
      font-family: 'Inter Fallback';
      src: local('Arial');
      ascent-override: 90.49%;
      descent-override: 22.56%;
      line-gap-override: 0%;
      size-adjust: 107.06%;
    }
    :root {
      font-family: Inter, 'Inter Fallback', Arial, sans-serif;
      color: var(--text);
      background: var(--app-background);
      font-synthesis: none;
      text-rendering: optimizeLegibility;
      -webkit-font-smoothing: antialiased;
      font-size: 16px;
      --app-background: #0c0d10;
      --app-width: 3200px;
      --app-space: clamp(20px, 2.5vw, 64px);
      --page-title: clamp(30px, 2.6vw, 52px);
      --control-height: 48px;
      --control-font: clamp(14px, 0.55vw, 18px);
      --panel-space: clamp(20px, 1.5vw, 32px);
      --panel-title: clamp(22px, 1.2vw, 30px);
      --body-size: clamp(14px, 0.65vw, 18px);
      --small-size: clamp(12px, 0.48vw, 18px);
      /* The design language comes from the room with a video, see docs/BRANDING.md. A surface is a
         shade in the light behind it, so it fits on every background. Only what lies over
         something else is solid. */
      --text: #f4f3ef;
      --text-soft: #d4d5de;
      --muted: #b0b1bd;
      --line: #ffffff14;
      --line-strong: #ffffff2e;
      --surface: #ffffff09;
      --surface-raised: #ffffff12;
      --surface-hover: #ffffff1f;
      --field: #0000004d;
      --solid: #15161b;
      --solid-raised: #3a3c45;
      /* Red is what to press, what is chosen and what went wrong. */
      --red: #ff263e;
      --red-bright: #ff7a8b;
      /* A slightly lighter red makes browsers draw the rest of a slider dark. */
      --red-slider: #ff4058;
      --on-red: #0c0b0d;
      --tint: #ff263e1f;
      --tint-line: #ff263e66;
      --online: #6fd6a4;
      --radius-small: 8px;
      --control-radius: 12px;
      --radius: 16px;
      --panel-radius: 20px;
      /* The light of a page without a video. */
      --page-light: radial-gradient(120% 620px at 50% -140px, #6d102447, transparent) no-repeat;
      --page-space: clamp(20px, 2.3vw, 64px);
      --ease: cubic-bezier(0.23, 1, 0.32, 1);
      color-scheme: dark;
    }
    * {
      box-sizing: border-box;
    }
    body {
      margin: 0;
      -webkit-text-size-adjust: 100%;
    }
    a {
      color: inherit;
      text-decoration: none;
    }
    button,
    input,
    select,
    textarea {
      font: inherit;
    }
    button,
    a,
    input {
      -webkit-tap-highlight-color: transparent;
    }
    button {
      cursor: pointer;
    }
    :where(button, a, summary) {
      touch-action: manipulation;
    }
    :where(button, summary) {
      -webkit-user-select: none;
      user-select: none;
    }
    @media (pointer: coarse) {
      :where(input, select, textarea) {
        font-size: max(16px, 1em) !important;
      }
    }
    :where(
      input:not([type='range']):not([type='checkbox']):not([type='radio']):not([type='file']):not(
          [type='hidden']
        ),
      select,
      textarea
    ) {
      min-height: var(--control-height);
      padding: 10px 12px;
      border: 1px solid var(--line-strong);
      border-radius: var(--control-radius);
      background: var(--field);
      color: var(--text);
      line-height: 1.5;
      max-width: 100%;
    }
    :where(input, textarea)::placeholder {
      color: #8e909e;
      opacity: 1;
    }
    :where(summary) {
      cursor: pointer;
    }
    :where(input[type='range']) {
      accent-color: var(--red-slider);
    }
    /* The repeated selector outranks the text field styles inside single components. */
    input[type='checkbox'][type='checkbox'] {
      appearance: none;
      display: inline-grid;
      place-content: center;
      width: 22px;
      height: 22px;
      min-height: 0;
      margin: 0;
      padding: 0;
      flex: none;
      border: 1.5px solid #747a88;
      border-radius: 6px;
      background: var(--field);
      cursor: pointer;
    }
    input[type='checkbox']::before {
      content: '';
      width: 12px;
      height: 12px;
      background: #0c0b0d;
      clip-path: polygon(14% 47%, 3% 59%, 39% 94%, 98% 20%, 86% 9%, 38% 70%);
      transform: scale(0);
    }
    input[type='checkbox'][type='checkbox']:checked {
      border-color: var(--red);
      background: var(--red);
    }
    input[type='checkbox']:checked::before {
      transform: none;
    }
    input[type='checkbox']:disabled {
      cursor: not-allowed;
      opacity: 0.5;
    }
    @media (forced-colors: active) {
      input[type='checkbox'][type='checkbox'] {
        appearance: auto;
      }
    }
    .vote-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      flex-shrink: 0;
      min-width: 44px;
      min-height: 44px;
      padding: 8px 6px;
      border: 1px solid var(--line);
      background: var(--surface-raised);
      color: var(--text);
      font-size: 13px;
      font-weight: 650;
      font-variant-numeric: tabular-nums;
    }
    @media (hover: hover) and (pointer: fine) {
      .vote-button:hover:enabled {
        border-color: var(--line-strong);
        background: var(--surface-hover);
      }
    }
    button:disabled {
      cursor: not-allowed;
      opacity: 0.5;
    }
    button:focus-visible,
    a:focus-visible,
    input:focus-visible,
    select:focus-visible,
    textarea:focus-visible,
    summary:focus-visible {
      outline: 2px solid var(--red);
      outline-offset: 4px;
    }
    button,
    input {
      border-radius: var(--control-radius);
    }
    h1,
    h2,
    h3,
    p {
      margin: 0;
    }
    button svg,
    a svg {
      flex-shrink: 0;
    }
    .red {
      color: var(--red);
    }
    .app-shell {
      display: block;
      min-height: 100dvh;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 9px;
      font-size: 21px;
      font-weight: 750;
      letter-spacing: -1px;
    }
    .brand img {
      width: 36px;
      height: 36px;
    }
    .nav-link {
      display: flex;
      align-items: center;
      gap: 12px;
      min-height: 50px;
      padding: 12px 14px;
      font-size: 14px;
      font-weight: 550;
      color: var(--text-soft);
      margin-bottom: 7px;
      border-radius: var(--control-radius);
      transition:
        color 160ms var(--ease),
        background 160ms var(--ease);
    }
    @media (hover: hover) and (pointer: fine) {
      .nav-link:hover {
        background: var(--surface-raised);
        color: #fff;
      }
    }
    .nav-link svg:last-child:not(:first-child) {
      margin-left: auto;
    }
    .workspace {
      min-width: 0;
    }
    .eyebrow {
      font-size: 12px;
      letter-spacing: 1.6px;
      font-weight: 700;
      line-height: 1.6;
    }
    .top-status {
      display: flex;
      align-items: center;
      gap: 9px;
      font-size: 13px;
      color: var(--text-soft);
    }
    .status-dot {
      width: 6px;
      height: 6px;
      display: inline-block;
      background: #888;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .status-dot.online {
      background: var(--online);
      box-shadow: 0 0 0 4px #6fd6a41f;
    }
    .app-page {
      min-height: 100svh;
      display: flex;
      flex-direction: column;
      background: var(--page-light) var(--app-background);
    }
    main.app-main {
      flex: 1;
      width: 100%;
      max-width: var(--app-width);
      margin-inline: auto;
      padding: 36px var(--app-space) 56px;
      padding-left: max(var(--app-space), env(safe-area-inset-left));
      padding-right: max(var(--app-space), env(safe-area-inset-right));
    }
    .app-page.tv-mode main.app-main {
      max-width: none;
    }
    @media (min-width: 2400px) {
      :root {
        --control-height: 56px;
      }
    }
    body .theater-mode.theater-mode.theater-mode .audio-stage:not(.fullscreen),
    body .theater-mode.theater-mode.theater-mode .concert-art {
      position: fixed;
      inset: 0;
      z-index: 100;
      width: 100%;
      height: 100dvh;
      max-height: none;
      aspect-ratio: auto;
      margin: 0;
      border: 0;
      border-radius: 0;
      background: black;
    }
    .theater-mode .concert-art img {
      object-fit: contain;
    }
    /*
     * The video is as large as the window allows. With a mouse the way out stands on it, next to
     * the volume: YouTube has its buttons 48px apart, 24px below the upper edge, at every size.
     * A touch screen shows other buttons there, so the way out stands beside the video or above
     * it, whichever leaves the larger video.
     */
    .theater-mode {
      --exit-size: 40px;
      --window-high: 100vh;
      --side: 0px;
      --above: 0px;
      --under: 0px;
      --video-wide: max(
        min(100vw - var(--side), var(--window-high) * 16 / 9),
        min(100vw, (var(--window-high) - var(--above)) * 16 / 9)
      );
      --video-tall: max(200px, var(--video-wide) * 9 / 16);
      --video-left: max(
        0px,
        min((100vw - var(--video-wide)) / 2, 100vw - var(--side) - var(--video-wide))
      );
      --video-top: min(
        max((var(--window-high) - var(--video-tall)) / 2, var(--above)),
        var(--window-high) - var(--video-tall)
      );
      --exit-left: calc(var(--video-left) + var(--video-wide) - 192px - var(--exit-size) / 2);
      --exit-top: calc(var(--video-top) + 24px - var(--exit-size) / 2);
    }
    @supports (height: 100dvh) {
      .theater-mode {
        --window-high: 100dvh;
      }
    }
    @media (pointer: coarse) {
      .theater-mode {
        --exit-size: 44px;
        --side: calc(var(--exit-size) + 8px + env(safe-area-inset-right));
        --above: calc(var(--exit-size) + 8px + env(safe-area-inset-top));
        --exit-left: calc(100vw - var(--exit-size) - 4px - env(safe-area-inset-right));
        --exit-top: calc(4px + env(safe-area-inset-top));
        /* Beside the video there is room for one button, so the second goes under the first. */
        --under: clamp(
          0px,
          (100vw - var(--side) - var(--video-left) - var(--video-wide) + 1px) * 1000,
          var(--exit-size) + 8px
        );
      }
    }
    /* Our buttons on the video look like YouTube's own, and leave and come back with them, see
       VideoIdle. On a touch screen they stand beside the video, and only grow fainter. */
    body .theater-mode .on-video.on-video.on-video {
      display: grid;
      place-content: center;
      width: var(--exit-size);
      height: var(--exit-size);
      min-width: 0;
      min-height: 0;
      padding: 0;
      border-color: transparent;
      background: transparent;
      color: white;
      filter: drop-shadow(0 0 3px #000c);
      transition: opacity 0.2s;
    }
    /* The wait is for a mouse that never stopped. */
    [data-video-idle]
      .theater-mode
      .on-video.on-video.on-video:not(:hover):not(:focus-visible):not([aria-expanded='true']) {
      opacity: 0;
      transition-delay: 0.2s;
    }
    @media (hover: none), (pointer: coarse) {
      body .theater-mode .on-video.on-video.on-video {
        animation: rest 0.6s 4s both;
      }
    }
    body
      .theater-mode
      .on-video.on-video.on-video:is(:hover, :focus-visible, [aria-expanded='true']) {
      background: #ffffff1f;
      animation: none;
    }
    @keyframes rest {
      to {
        opacity: 0.4;
      }
    }
    body .theater-mode .audio-stage:not(.fullscreen) > .player-mount {
      position: absolute;
      left: var(--video-left);
      top: var(--video-top);
      width: var(--video-wide);
      height: var(--video-tall);
    }
    /* A phone without real full screen always shows the way out, in a row of its own. */
    body .audio-stage.fullscreen-fallback > .player-mount {
      --exit-row: calc(
        max(var(--control-height), 5.6 * var(--u, 0px)) + 16px + env(safe-area-inset-top)
      );
      top: var(--exit-row);
      height: calc(100% - var(--exit-row));
    }
    .context-bar {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--panel-radius);
      padding: 20px;
      margin-bottom: 24px;
    }
    main {
      width: 100%;
      max-width: 1800px;
      margin: auto;
      padding: clamp(28px, 3vw, 64px) var(--page-space);
    }
    .welcome {
      padding-top: clamp(16px, 2.5vw, 52px);
      max-width: 1280px;
    }
    .welcome h1 {
      font-size: clamp(52px, 6.4vw, 104px);
      line-height: 1.01;
      letter-spacing: -0.065em;
      font-weight: 750;
      margin: 24px 0;
    }
    .intro {
      font-size: clamp(16px, 1.1vw, 20px);
      color: var(--muted);
      line-height: 1.7;
      max-width: 540px;
    }
    .room-forms {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 20px;
      margin-top: 40px;
      max-width: 1100px;
    }
    .room-forms > form {
      padding: clamp(22px, 2vw, 34px);
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--panel-radius);
      min-width: 0;
    }
    .room-forms h2 {
      font-size: 24px;
      letter-spacing: -0.035em;
      line-height: 1.25;
    }
    .room-forms p {
      color: var(--muted);
      font-size: 14px;
      line-height: 1.7;
      margin-top: 9px;
    }
    .room-forms label {
      display: block;
      color: var(--text-soft);
      font-size: 13px;
      font-weight: 550;
      margin: 24px 0 10px;
    }
    .room-forms input {
      width: 100%;
      height: 50px;
      padding: 0 16px;
      font-size: 16px;
    }
    .room-forms .button {
      margin-top: 14px;
      width: 100%;
      justify-content: space-between;
    }
    .button {
      min-height: var(--control-height);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      border: 1px solid transparent;
      border-radius: var(--control-radius);
      padding: 12px 18px;
      font-size: var(--control-font);
      font-weight: 650;
      line-height: 1.4;
      transition:
        transform 120ms var(--ease),
        background 160ms var(--ease),
        border-color 160ms var(--ease),
        color 160ms var(--ease);
    }
    .primary {
      background: var(--red);
      color: var(--on-red);
    }
    @media (hover: hover) and (pointer: fine) {
      .primary:hover:enabled,
      a.primary:hover {
        background: var(--red-bright);
      }
    }
    .secondary {
      background: var(--surface-raised);
      color: var(--text);
      border-color: var(--line);
    }
    @media (hover: hover) and (pointer: fine) {
      .secondary:hover:enabled,
      a.secondary:hover {
        background: var(--surface-hover);
        border-color: var(--line-strong);
      }
    }
    .button:active:enabled,
    a.button:active {
      filter: brightness(0.88);
    }
    @media (prefers-reduced-motion: no-preference) {
      html:not([data-motion='off']) .button:active:enabled:not(:focus-visible),
      html:not([data-motion='off']) a.button:active:not(:focus-visible) {
        transform: scale(0.97);
      }
    }
    .room-heading {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 24px;
      margin-bottom: 32px;
    }
    .room-heading .eyebrow {
      color: var(--muted);
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .room-heading .eyebrow > span {
      color: #4c4b52;
      margin: 0 5px;
    }
    .room-heading h1 {
      font-size: clamp(30px, 3.5vw, 48px);
      letter-spacing: -2px;
      line-height: 1.15;
      margin-top: 12px;
      overflow-wrap: anywhere;
    }
    .invite {
      flex-shrink: 0;
    }
    .button.invite .room-code {
      color: inherit;
      border-color: currentColor;
    }
    .room-code {
      font-family: monospace;
      letter-spacing: 1px;
      color: var(--muted);
      border-left: 1px solid var(--line-strong);
      padding-left: 12px;
      font-size: 12px;
    }
    .listening-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.75fr) minmax(300px, 1fr);
      gap: clamp(24px, 2vw, 40px);
      align-items: start;
    }
    .section-heading {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 20px;
    }
    .section-heading h2 {
      font-size: 20px;
      letter-spacing: -0.035em;
    }
    .section-heading > .eyebrow {
      font-size: 12px;
      letter-spacing: 1.4px;
      color: var(--muted);
    }
    .count {
      font-size: 13px;
      background: var(--surface-hover);
      border-radius: 4px;
      padding: 3px 8px;
      color: var(--text-soft);
    }
    .audio-stage {
      aspect-ratio: 16/9;
      /* YouTube asks for a player of at least 200 by 200 pixels, plus the border here. The
         stated width keeps the ratio from widening the box on a narrow phone. */
      width: 100%;
      min-height: 202px;
      position: relative;
      overflow: hidden;
      background: var(--solid);
      border: 1px solid var(--line);
      border-radius: var(--radius);
    }
    .audio-stage > div:first-child,
    .audio-stage iframe {
      width: 100%;
      height: 100%;
      position: absolute;
      inset: 0;
      border: 0;
    }
    .audio-prompt {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-direction: column;
      gap: 14px;
    }
    .audio-prompt p {
      font-size: 12px;
      color: var(--muted);
    }
    .record {
      width: 116px;
      height: 116px;
      border-radius: 50%;
      background: repeating-radial-gradient(circle at center, #161619 0 3px, #242428 4px 5px);
      display: grid;
      place-items: center;
      box-shadow: 0 8px 26px #0006;
    }
    .record > span {
      display: grid;
      place-content: center;
      width: 48px;
      height: 48px;
      background: #0c0d10;
      border-radius: 50%;
      font-size: 25px;
      font-weight: 750;
      letter-spacing: -3px;
      position: relative;
    }
    .record .red {
      position: absolute;
      right: 5px;
      bottom: 6px;
    }
    .track-meta {
      padding: 24px 0 18px;
    }
    .track-meta > .eyebrow {
      font-size: 12px;
    }
    .track-meta h2 {
      font-size: 23px;
      line-height: 1.35;
      letter-spacing: -0.7px;
      margin-top: 7px;
      overflow-wrap: anywhere;
    }
    .track-meta p {
      font-size: 14px;
      color: var(--muted);
      margin-top: 7px;
    }
    /* The side panel scrolls inside its own frame, so its edges stay on the lines of the page. */
    .side-panel {
      border: 1px solid var(--line);
      border-radius: var(--panel-radius);
      background: var(--surface);
    }
    .side-panel .invite-panel {
      margin: 12px;
    }
    /* Beside the video the panel is a shade in its light, not a box. What continues below fades
       out, and only the part under the tabs scrolls. */
    @media (min-width: 901px) {
      .side-panel {
        --panel-bar: transparent;
        border-color: transparent;
        background: #0c0d1080;
        mask-image: linear-gradient(#000 calc(100% - 52px), transparent);
      }
      .side-panel,
      .side-panel .music-workspace {
        display: flex;
        flex-direction: column;
      }
      .side-panel .music-workspace {
        flex: 0 1 auto;
        min-height: 300px;
      }
      .side-panel .workspace-nav,
      .side-panel .invite-panel {
        flex: none;
        border-color: transparent;
      }
      .side-panel .workspace-panel.workspace-panel {
        flex: 0 1 auto;
        min-height: 0;
        overflow: auto;
        overscroll-behavior: contain;
        scrollbar-width: thin;
        scrollbar-color: #ffffff2e transparent;
        mask-image: linear-gradient(transparent, #000 14px);
      }
      .side-panel .workspace-panel::after {
        display: block;
        height: 36px;
        content: '';
      }
      .side-panel .workspace-panel #festival-title {
        scroll-margin-top: 24px;
      }
    }
    /* While a video plays, its light reaches the whole page. */
    .app-page.video-light {
      overflow-x: clip;
      background: var(--app-background);
    }
    /* What can be done about a page waits beside its title until it is wanted. */
    @media (min-width: 901px) {
      .app-page:not(.tv-mode, .theater-mode) .page-actions .secondary:not(:hover) {
        border-color: transparent;
        background: transparent;
      }
    }
    .page-note {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 16px;
      margin-top: 6px;
      color: var(--muted);
      font-size: 13px;
      line-height: 1.6;
    }
    .page-note .status-dot {
      margin-right: 9px;
    }
    /* The note ends where the light around the video begins, see `Ambience.svelte`. */
    .page-toolbar.noted:not(.compact) {
      margin-bottom: clamp(20px, 2.2vw, 60px);
    }
    @media (min-width: 901px) {
      .page-toolbar.noted {
        align-items: center;
      }
    }
    /* The one line under the video: the song, the reactions, and what comes next. */
    .song-line {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto auto;
      align-items: center;
      gap: 14px 16px;
      padding-top: 18px;
    }
    .song-line .track-meta {
      padding: 0;
    }
    .song-line .track-meta h2 {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      overflow: hidden;
      margin: 0;
      font-size: 20px;
    }
    .song-line .track-meta p {
      margin-top: 4px;
    }
    .song-line > .progress {
      grid-column: 1 / -1;
      order: 2;
    }
    .song-line .next-track {
      width: 48px;
      padding: 0;
    }
    /* One of the row, like the reactions beside it. */
    .song-line .next-track:not(:hover) {
      border-color: transparent;
      background: transparent;
    }
    .song-line .next-track span {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    .transport {
      position: relative;
      display: flex;
      align-items: center;
      gap: 13px;
    }
    .icon-button {
      width: 44px;
      height: 44px;
      display: grid;
      place-content: center;
      border: 1px solid transparent;
      color: var(--text-soft);
      background: transparent;
      flex-shrink: 0;
    }
    .icon-button:hover {
      background: var(--surface-hover);
    }
    .timeline {
      flex: 1;
      min-width: 0;
    }
    .empty-stage {
      min-height: 320px;
      border: 1px solid var(--line);
      background: var(--surface);
      border-radius: var(--radius);
      display: flex;
      align-items: center;
      justify-content: center;
      flex-direction: column;
      gap: 20px;
      text-align: center;
      padding: 28px;
    }
    .empty-stage h2 {
      font-size: 24px;
      line-height: 1.3;
      letter-spacing: -0.8px;
    }
    .empty-stage p {
      font-size: 13px;
      color: var(--muted);
      line-height: 1.8;
    }
    .queue-panel {
      display: flex;
      flex-direction: column;
      border: 1px solid var(--line);
      border-radius: var(--panel-radius);
      background: var(--surface);
      padding: 24px;
      min-width: 0;
    }
    .queue-list,
    .search-results {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .queue-list {
      max-height: min(52vh, 600px);
      overflow: auto;
      scrollbar-width: thin;
      scrollbar-color: #ffffff2e transparent;
      scrollbar-gutter: stable;
    }
    .queue-list li,
    .search-results li {
      display: flex;
      align-items: center;
      gap: 12px;
      min-height: 70px;
      border-top: 1px solid var(--line);
      padding: 10px 0;
    }
    .track-number {
      color: var(--muted);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      min-width: 18px;
    }
    .track-info {
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }
    .track-info strong {
      font-weight: 600;
      font-size: 14px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      line-height: 1.6;
    }
    .track-info > span {
      font-size: 12px;
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .duration {
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      color: var(--muted);
      flex-shrink: 0;
    }
    .empty-queue {
      flex: 1;
      min-height: 240px;
      display: flex;
      justify-content: center;
      align-items: center;
      flex-direction: column;
      text-align: center;
      gap: 16px;
      color: var(--muted);
    }
    .empty-queue h3 {
      font-size: 15px;
      color: var(--text-soft);
      font-weight: 500;
    }
    .empty-queue p {
      font-size: 13px;
      color: var(--muted);
      line-height: 1.8;
    }
    .queue-footer {
      display: flex;
      align-items: center;
      gap: 10px;
      border-top: 1px solid var(--line);
      padding-top: 18px;
      margin-top: auto;
      color: var(--muted);
      font-size: 12px;
    }
    .discovery {
      border: 1px solid var(--line);
      border-radius: var(--panel-radius);
      background: var(--surface);
      margin-top: 32px;
      padding: clamp(22px, 2vw, 32px);
    }
    .discovery .section-heading h2 {
      font-size: 24px;
      margin-top: 8px;
      letter-spacing: -0.8px;
    }
    .search-form {
      display: flex;
      align-items: center;
      gap: 12px;
      background: var(--field);
      border: 1px solid var(--line-strong);
      border-radius: var(--radius);
      padding: 6px 6px 6px 16px;
    }
    .search-form > svg {
      color: var(--muted);
      flex-shrink: 0;
    }
    .search-form input {
      flex: 1;
      min-width: 0;
      background: transparent;
      border: 0;
      color: var(--text);
      height: 46px;
      font-size: 16px;
    }
    .search-form input:focus {
      outline-offset: 0;
    }
    .search-summary {
      font-size: 13px;
      color: var(--muted);
      margin: 16px 0;
      line-height: 1.7;
    }
    .search-results li {
      min-height: 68px;
      padding: 10px 12px;
    }
    .search-results li:hover {
      background: var(--surface);
    }
    .add-track {
      background: var(--surface-raised);
    }
    .footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
      padding: 26px 44px;
      border-top: 1px solid var(--line);
      color: var(--muted);
    }
    .footer > span:first-of-type {
      font-weight: 750;
      font-size: 18px;
      letter-spacing: -0.8px;
    }
    .footer > span:last-child {
      font-size: 12px;
      letter-spacing: 1.8px;
    }
    .error-message,
    .audio-message {
      border: 1px solid var(--tint-line);
      background: linear-gradient(var(--tint), var(--tint)) var(--solid);
      border-radius: var(--control-radius);
      padding: 16px;
      font-size: 14px;
      line-height: 1.7;
      margin-top: 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
    }
    .error-message {
      position: sticky;
      bottom: 16px;
      z-index: 3;
    }
    .error-message .button {
      flex-shrink: 0;
    }
    /* Said in passing: the music goes on, and nobody has to do anything. It never
       floats, because in a low window it would lie on a video that is playing. */
    .error-message.calm {
      position: static;
      border-color: var(--line);
      background: var(--surface);
      color: var(--muted);
    }
    .audio-message {
      margin-top: 12px;
      flex-wrap: wrap;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
    }
    .skip-link {
      position: fixed;
      top: -100px;
      left: 20px;
      background: var(--red);
      padding: 15px;
      z-index: 20;
      color: #000;
    }
    .skip-link:focus {
      top: 15px;
    }
    @media (min-width: 1600px) {
      main {
        padding-top: 55px;
      }
      .welcome {
        padding-top: 60px;
      }
    }
    @media (max-width: 1150px) {
      .brand {
        font-size: 19px;
      }
      main {
        padding: 30px;
      }
      .listening-grid {
        gap: 22px;
        grid-template-columns: minmax(0, 1.4fr) minmax(220px, 1fr);
      }
      .queue-panel {
        padding-left: 20px;
      }
      .room-heading {
        align-items: flex-start;
      }
      .invite {
        font-size: 0;
        gap: 10px;
      }
      .room-code {
        border: 0;
        padding: 0;
      }
      .audio-prompt .record {
        width: 85px;
        height: 85px;
      }
      .audio-prompt {
        gap: 10px;
      }
      .audio-prompt p {
        font-size: 12px;
      }
      .room-forms {
        gap: 25px;
      }
      .welcome h1 {
        letter-spacing: -0.06em;
      }
    }
    @media (max-width: 800px) {
      .app-shell {
        display: block;
      }
      .brand {
        font-size: 21px;
        max-width: 190px;
      }
      .nav-link {
        min-height: 44px;
        flex: 1;
        justify-content: center;
        margin: 0;
        padding: 10px 6px;
        font-size: 12px;
        gap: 7px;
      }
      .nav-link svg {
        width: 16px;
      }
      .nav-link svg:last-child:not(:first-child) {
        display: none;
      }
      .top-status {
        font-size: 12px;
      }
      main {
        padding: 28px 22px;
      }
      .welcome {
        padding-top: 14px;
      }
      .welcome h1 {
        font-size: clamp(55px, 11vw, 90px);
        letter-spacing: -0.06em;
      }
      .room-heading {
        display: block;
        margin-bottom: 27px;
      }
      .room-heading h1 {
        font-size: 36px;
        margin-bottom: 18px;
      }
      .invite {
        font-size: 13px;
      }
      .room-code {
        font-size: 12px;
        border-left: 1px solid var(--line-strong);
        padding-left: 10px;
      }
      .listening-grid {
        grid-template-columns: 1fr;
        gap: 34px;
      }
      .queue-panel {
        border-left: 0;
        padding: 22px;
      }
      .queue-list {
        max-height: 300px;
      }
      .empty-queue {
        min-height: 175px;
      }
      .queue-footer {
        margin-top: 16px;
      }
      .track-meta h2 {
        font-size: 23px;
      }
      .empty-stage {
        min-height: 285px;
      }
      .audio-prompt .record {
        width: 100px;
        height: 100px;
      }
      .discovery {
        margin-top: 30px;
        padding-top: 27px;
      }
      .footer {
        padding: 25px 22px;
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: 16px;
      }
      .footer > span:first-of-type {
        text-align: right;
        font-size: 18px;
      }
      .footer > a {
        grid-column: 1/-1;
        text-align: center;
        white-space: nowrap;
      }
      .footer > span:last-child {
        grid-column: 1/-1;
        text-align: center;
      }
      .room-forms {
        margin-top: 35px;
      }
      .welcome .eyebrow {
        font-size: 12px;
      }
      .intro {
        font-size: 15px;
      }
    }
    @media (max-width: 500px) {
      .room-forms {
        grid-template-columns: 1fr;
        gap: 30px;
      }
      .room-forms form + form {
        border-top: 1px solid var(--line);
        padding-top: 28px;
      }
      .room-forms label {
        margin-top: 18px;
      }
      .welcome h1 {
        font-size: 57px;
        letter-spacing: -3.8px;
      }
      .search-form {
        gap: 8px;
        padding-left: 11px;
      }
      .search-form input {
        font-size: 13px;
      }
      .search-form .button {
        font-size: 12px;
        padding: 9px 11px;
        gap: 0;
      }
      .search-form > svg {
        width: 16px;
      }
      .audio-prompt .record {
        width: 74px;
        height: 74px;
      }
      .audio-prompt .button {
        min-height: 40px;
        font-size: 12px;
        padding: 8px 12px;
      }
      .audio-prompt p {
        font-size: 12px;
      }
      .audio-prompt {
        gap: 8px;
      }
      .room-heading .eyebrow {
        font-size: 12px;
        gap: 5px;
      }
      .track-meta h2 {
        font-size: 21px;
      }
      .error-message {
        flex-wrap: wrap;
        gap: 12px;
      }
      .search-results li {
        padding: 8px 2px;
        gap: 10px;
      }
      .footer > span:last-child {
        font-size: 12px;
      }
      .transport {
        gap: 8px;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      *,
      *::before,
      *::after {
        animation: none !important;
        transition: none !important;
        scroll-behavior: auto !important;
      }
    }

    .room-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    @media (max-width: 800px) {
      .room-actions {
        gap: 8px;
      }
    }

    button.nav-link {
      width: auto;
      text-align: left;
      border: 0;
      background: transparent;
      border-radius: 5px;
    }
    .checkbox-label,
    .room-forms .checkbox-label {
      display: flex;
      gap: 12px;
      align-items: center;
      font-size: 14px;
      line-height: 1.7;
    }
    @media (max-width: 800px) {
      button.nav-link {
        width: auto;
      }
      .nav-link {
        flex-shrink: 0;
        white-space: nowrap;
      }
    }

    /* One picture for a TV, for listening rooms and public concerts. Everything is a share of
       the screen's height (or the width of a narrow one), so it reads the same from the sofa
       at every resolution. --u is one hundredth of a 16:9 picture's height. */
    .tv-mode {
      --u: min(1vh, 0.5625vw);
      --tv-screen: 100vh;
      --tv-space: calc(3 * var(--u));
      --tv-gap: calc(3 * var(--u));
      --tv-sidebar: calc(37 * var(--u));
      --tv-track: calc(4.8 * var(--u));
      --tv-body: calc(2.8 * var(--u));
      --tv-small: calc(2.25 * var(--u));
      /* The video takes the width beside the sidebar, or the height the song's name leaves. */
      --tv-video: min(
        100vw - 2 * var(--tv-space) - var(--tv-gap) - var(--tv-sidebar),
        (var(--tv-screen) - 23 * var(--u)) * 16 / 9
      );
    }
    @supports (height: 1dvh) {
      .tv-mode {
        --u: min(1dvh, 0.5625vw);
        --tv-screen: 100dvh;
      }
    }
    .app-page.tv-mode main.app-main {
      width: 100%;
      max-width: none;
      margin: 0;
      padding: var(--tv-space);
    }
    .tv-mode .button {
      min-height: calc(5.6 * var(--u));
      padding: calc(0.8 * var(--u)) calc(2 * var(--u));
      border-radius: calc(1.2 * var(--u));
      font-size: var(--tv-small);
    }
    /* Somebody can hold a TV view in their hands too. */
    @media (min-width: 701px) and (pointer: coarse) {
      .tv-mode.tv-mode .page-actions.page-actions .button {
        min-height: max(40px, calc(5.6 * var(--u)));
      }
    }
    [data-tv-idle] .tv-mode {
      cursor: none;
    }
    .tv-mode .page-actions {
      transition: opacity 0.3s ease;
    }
    /* A remote control moves the focus, so what it stands on stays in view. */
    [data-tv-idle] .tv-mode .page-actions:not(:has(:focus-visible)) {
      opacity: 0;
      /* The tap that wakes the buttons must not press one nobody could see. */
      pointer-events: none;
    }
    @supports not selector(:has(a)) {
      [data-tv-idle] .tv-mode .page-actions:not(:focus-within) {
        opacity: 0;
        pointer-events: none;
      }
    }

    /* Nobody scrolls on a TV, and nothing lies on the video. */
    @media (min-width: 701px) {
      .tv-mode .tv-grid.tv-grid {
        display: grid;
        /* On a screen wider than 16:9 the column beside the video grows. */
        grid-template-columns: var(--tv-video) minmax(var(--tv-sidebar), 1fr);
        grid-template-rows: minmax(0, 1fr);
        gap: 0 var(--tv-gap);
        align-items: stretch;
        height: calc(var(--tv-screen) - 2 * var(--tv-space));
      }
      .tv-mode .tv-grid .tv-picture.tv-picture,
      .tv-mode.tv-mode .tv-grid .audio-stage:not(.fullscreen) {
        width: var(--tv-video);
        margin: 0;
        border: 0;
        border-radius: calc(1 * var(--u));
      }
      .tv-mode .tv-grid > :is(.listening-grid, .current-track) {
        position: relative;
        grid-column: 1;
        grid-row: 1;
        min-width: 0;
      }
      .tv-mode .tv-side.tv-side.tv-side {
        grid-column: 2;
        grid-row: 1;
        margin: 0;
        position: relative;
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        gap: calc(2.2 * var(--u));
      }
      .tv-mode .tv-side > .tv-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--muted);
        font-size: calc(2.9 * var(--u));
        font-weight: 650;
        line-height: 1.2;
        letter-spacing: -0.02em;
      }
      .tv-mode .page-toolbar.page-toolbar {
        position: absolute;
        width: 0;
        margin: 0;
      }
      .tv-mode .page-heading.page-heading {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
      }
      /* The buttons share the line of the song's name, which gets it back when they leave. */
      .tv-mode .page-actions,
      .tv-mode .page-actions .room-actions {
        flex-wrap: nowrap;
        gap: calc(1.2 * var(--u));
      }
      .tv-mode .page-actions.page-actions {
        position: fixed;
        z-index: 4;
        top: calc(var(--tv-space) + var(--tv-video) * 9 / 16 + 2.4 * var(--u));
        right: calc(100vw - var(--tv-space) - var(--tv-video));
        width: auto;
        max-width: none;
        font-size: var(--tv-small);
      }
      .tv-mode .tv-song.tv-song {
        width: var(--tv-video);
        padding-top: calc(2 * var(--u));
      }
      .tv-mode .tv-song.tv-song .track-meta {
        margin: 0;
        padding: 0;
      }
      :root:not([data-tv-idle]) .tv-mode .tv-song.tv-song .track-meta {
        padding-right: calc(80 * var(--u));
      }
      .tv-mode .tv-song.tv-song .track-meta :is(h2, p) {
        margin: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .tv-mode .tv-song.tv-song .track-meta h2 {
        font-size: var(--tv-track);
        line-height: 1.2;
        letter-spacing: -0.035em;
      }
      .tv-mode .tv-song.tv-song .track-meta p {
        font-size: var(--tv-body);
        line-height: 1.35;
      }
      .tv-mode .tv-song .song-progress {
        margin-top: calc(1.2 * var(--u));
      }
      .tv-mode .page-actions.page-actions .button {
        flex: none;
        min-height: calc(5.6 * var(--u));
        border-radius: calc(1.2 * var(--u));
        font-size: var(--tv-small);
        white-space: nowrap;
      }
      .tv-mode .page-actions .next-track {
        width: calc(5.6 * var(--u));
        padding: 0;
      }
      .tv-mode .page-actions .next-track span {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
      }
      /* In its own line at the foot, so the song never moves for it. */
      .tv-mode.tv-mode.tv-mode .player-status {
        position: absolute;
        bottom: 0;
        left: 0;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        font-size: var(--tv-small);
        line-height: 1.2;
      }
      /* Something is wrong: said beside the video or below it, never on it. */
      .tv-mode.tv-mode .player-area .audio-message,
      .tv-mode.tv-mode .error-message {
        position: fixed;
        bottom: var(--tv-space);
        margin: 0;
        padding: calc(2 * var(--u));
        border-radius: calc(1.4 * var(--u));
        font-size: var(--tv-small);
        line-height: 1.5;
        box-shadow: 0 12px 40px #000c;
      }
      .tv-mode.tv-mode .player-area .audio-message {
        z-index: 5;
        right: var(--tv-space);
        width: var(--tv-sidebar);
      }
      .tv-mode.tv-mode .error-message {
        z-index: 6;
        /* Low enough to cover only the progress line. */
        padding: calc(1.2 * var(--u)) calc(2 * var(--u));
        left: var(--tv-space);
        width: var(--tv-video);
      }
    }
    /* A phone in TV mode stacks the same parts, in sizes for the hand. */
    @media (max-width: 700px) {
      .tv-mode {
        --u: 6.5px;
      }
      .tv-mode .tv-grid.tv-grid {
        display: flex;
        flex-direction: column;
        align-items: stretch;
      }
      .tv-mode .page-toolbar.page-toolbar {
        margin-bottom: 16px;
      }
      .tv-mode .song-progress {
        margin-top: 12px;
      }
      .tv-mode .concert-playback {
        margin-top: 16px;
      }
      .tv-mode .tv-side.tv-side {
        order: 1;
        margin-top: 24px;
        display: grid;
        gap: 24px;
      }
      .tv-mode .tv-side > .tv-name {
        display: none;
      }
    }

    .tv-mode.tv-mode.tv-mode.tv-mode .player-status.well,
    .tv-mode .control-scope,
    .tv-mode .permission-note {
      display: none;
    }
    .tv-mode .audio-prompt.audio-prompt p {
      font-size: var(--tv-small);
    }
    .tv-mode .room-sharing.room-sharing.room-sharing {
      margin: 0;
    }
    .tv-mode .invitation.invitation {
      max-width: none;
      display: grid;
      justify-items: center;
      gap: calc(0.9 * var(--u));
      padding: calc(1.6 * var(--u));
      border-radius: calc(1.6 * var(--u));
    }
    .tv-mode .invitation.invitation .qr {
      width: calc(22 * var(--u));
      border-radius: calc(0.8 * var(--u));
    }
    .tv-mode .invitation.invitation strong {
      font-size: calc(3.6 * var(--u));
      line-height: 1.1;
      letter-spacing: 0.1em;
      /* The space after the last letter would push the code off its centre. */
      margin-right: -0.1em;
    }
    .tv-mode .invitation.invitation p {
      font-size: var(--tv-small);
      line-height: 1.3;
    }
  }
</style>
