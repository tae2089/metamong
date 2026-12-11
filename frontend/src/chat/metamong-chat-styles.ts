import { css } from "lit";

export const chatStyles = css`
  :host {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    color: var(--text, #e8eaed);
  }
  .chat-root {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    position: relative;
  }
  .messages {
    flex: 1;
    overflow-y: auto;
    padding: 20px 20px 24px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .empty {
    margin: auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    text-align: center;
    max-width: 280px;
    padding: 16px;
  }
  .empty-logo {
    width: 40px;
    height: 40px;
    border-radius: 10px;
    opacity: 0.9;
  }
  .empty-title {
    margin: 0;
    color: #9aa0a6;
    font-size: 13px;
    line-height: 1.5;
  }
  .empty-hints {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
    margin-top: 4px;
  }
  .hint-chip {
    font-size: 11.5px;
    padding: 5px 10px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.09);
    color: #c4c7ce;
  }
  .hint-chip:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #fff;
  }
  .msg {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
    font-size: 13.5px;
    line-height: 1.7;
    color: #e2e4e8;
  }
  .msg-user {
    align-self: flex-end;
    align-items: flex-end;
    max-width: 82%;
    gap: 6px;
  }
  .user-bubble {
    background: #232428;
    border: 1px solid rgba(255, 255, 255, 0.09);
    border-radius: 14px;
    padding: 10px 16px;
    color: #f1f2f4;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .msg-footer-user {
    justify-content: flex-end;
    padding-right: 4px;
    opacity: 0;
    transition: opacity 140ms ease;
  }
  .msg-user:hover .msg-footer-user,
  .msg-user:focus-within .msg-footer-user,
  .msg-footer-user.copied {
    opacity: 1;
  }
  .msg-footer-assistant {
    opacity: 0.72;
    transition: opacity 140ms ease;
  }
  .msg-assistant:hover .msg-footer-assistant,
  .msg-assistant:focus-within .msg-footer-assistant,
  .msg-footer-assistant.copied {
    opacity: 1;
  }
  .work-summary-static {
    font-size: 12.5px;
    color: #8b8d96;
    padding-bottom: 8px;
    margin-bottom: 4px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }
  .msg-assistant {
    align-self: stretch;
    padding: 0 2px;
  }
  .msg-err .msg-text,
  .msg-err .msg-md {
    color: #f87171;
  }
  .msg-text {
    white-space: pre-wrap;
    word-break: break-word;
  }
  .work-summary {
    margin-bottom: 4px;
  }
  .work-toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    font-size: 12.5px;
    color: #8b8d96;
    list-style: none;
    user-select: none;
    padding-bottom: 8px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }
  .work-toggle::-webkit-details-marker {
    display: none;
  }
  .work-toggle:hover {
    color: #d8dce4;
  }
  .work-chev {
    font-size: 14px;
    line-height: 1;
    transition: transform 140ms ease;
  }
  .work-summary[open] > .work-toggle .work-chev {
    transform: rotate(90deg);
  }
  .work-details {
    margin-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .work-group-head {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 12.5px;
    color: #9aa0a6;
    padding: 3px 2px;
  }
  .work-check {
    display: inline-flex;
    color: #8b8d96;
  }
  .msg-footer {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 2px;
    color: #8b8d96;
  }
  .msg-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border-radius: 6px;
    color: #8b8d96;
    background: transparent;
    border: 1px solid transparent;
  }
  .msg-icon-btn:hover {
    background: rgba(255, 255, 255, 0.07);
    color: #e8eaed;
  }
  .msg-time {
    font-size: 11.5px;
    color: #7c808a;
  }
  .msg-md {
    display: flex;
    flex-direction: column;
    gap: 12px;
    word-break: break-word;
  }
  .md-p {
    margin: 0;
    white-space: pre-wrap;
  }
  .md-h1,
  .md-h2,
  .md-h3,
  .md-h4,
  .md-h5,
  .md-h6 {
    margin: 8px 0 0;
    font-weight: 600;
    line-height: 1.4;
    color: #f3f4f6;
  }
  .md-h1 {
    font-size: 16px;
  }
  .md-h2 {
    font-size: 14.5px;
  }
  .md-h3 {
    font-size: 13.5px;
  }
  .md-h4,
  .md-h5,
  .md-h6 {
    font-size: 13px;
    color: #d8dce4;
  }
  .md-hr {
    border: none;
    border-top: 1px solid rgba(255, 255, 255, 0.12);
    margin: 4px 0;
  }
  .md-del {
    color: #9ca3af;
    text-decoration: line-through;
  }
  .md-list {
    margin: 0;
    padding-left: 20px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .md-list .md-list {
    margin-top: 4px;
  }
  .md-list li > .md-code-block {
    margin-top: 8px;
  }
  .md-task-item {
    list-style: none;
    margin-left: -20px;
    display: flex;
    align-items: flex-start;
    gap: 7px;
  }
  .md-task-check {
    margin-top: 3px;
    accent-color: #60a5fa;
    pointer-events: none;
  }
  .md-quote {
    margin: 0;
    padding: 6px 12px;
    border-left: 2.5px solid rgba(255, 255, 255, 0.22);
    background: rgba(255, 255, 255, 0.03);
    border-radius: 0 6px 6px 0;
    color: #b4b7c0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .md-table-wrap {
    overflow-x: auto;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.09);
    background: rgba(255, 255, 255, 0.015);
  }
  .md-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12.5px;
  }
  .md-table th {
    background: rgba(255, 255, 255, 0.04);
    font-weight: 600;
    padding: 8px 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.1);
    color: #f3f4f6;
    text-align: left;
  }
  .md-table td {
    padding: 7px 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    color: #d8dce4;
  }
  .md-table tbody tr:last-child td {
    border-bottom: none;
  }
  .find-bar {
    position: absolute;
    top: 10px;
    right: 14px;
    z-index: 20;
  }
  ::highlight(mm-find) {
    background: rgba(250, 204, 21, 0.28);
    color: inherit;
  }
  ::highlight(mm-find-current) {
    background: rgba(59, 130, 246, 0.55);
    color: #fff;
  }
  .scroll-bottom-btn {
    align-self: center;
    margin-top: -20px;
    margin-bottom: 4px;
    z-index: 5;
    width: 32px;
    height: 32px;
    padding: 0;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: #1f222b;
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: #e8eaed;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
  }
  .scroll-bottom-btn:hover {
    background: #2a2e3a;
  }
  .inline-code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    padding: 2px 6px;
    border-radius: 6px;
    background: #232428;
    border: 1px solid rgba(255, 255, 255, 0.12);
    color: #e6e7eb;
  }
  .md-link {
    color: #60a5fa;
    text-decoration: none;
  }
  .md-link:hover {
    text-decoration: underline;
  }
  .md-code-block {
    border-radius: 10px;
    background: #0f1117;
    border: 1px solid rgba(255, 255, 255, 0.09);
    overflow: hidden;
  }
  .md-code-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 12px;
    background: rgba(255, 255, 255, 0.035);
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    font-size: 11px;
    color: #8b8d96;
  }
  .md-code-lang {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    text-transform: lowercase;
  }
  .md-copy-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 5px;
    color: #9aa0a6;
  }
  .md-copy-btn:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #fff;
  }
  .md-pre {
    margin: 0;
    padding: 12px 14px;
    overflow-x: auto;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    line-height: 1.55;
    color: #d8dce4;
  }
  .hljs-keyword,
  .hljs-selector-tag {
    color: #c084fc;
  }
  .hljs-string,
  .hljs-attr {
    color: #86efac;
  }
  .hljs-number,
  .hljs-literal {
    color: #fbbf24;
  }
  .hljs-title,
  .hljs-function {
    color: #60a5fa;
  }
  .hljs-comment {
    color: #6b7280;
    font-style: italic;
  }
  .hljs-type,
  .hljs-built_in {
    color: #67e8f9;
  }
  .thinking {
    font-size: 12.5px;
    color: #8b8d96;
    padding-left: 16px;
  }
  .thinking summary {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 3px 6px;
    border-radius: 6px;
    cursor: pointer;
    list-style: none;
  }
  .thinking summary::-webkit-details-marker {
    display: none;
  }
  .thinking summary:hover {
    background: rgba(255, 255, 255, 0.04);
    color: #c4c7ce;
  }
  .think-icon {
    display: inline-flex;
    color: #7c808a;
  }
  .thinking pre {
    white-space: pre-wrap;
    margin: 4px 0 6px 20px;
    padding: 8px 10px;
    background: rgba(255, 255, 255, 0.025);
    border-left: 2px solid rgba(255, 255, 255, 0.12);
    border-radius: 0 6px 6px 0;
    font-family: inherit;
    font-size: 12px;
    line-height: 1.55;
    color: #9aa0a6;
  }
  .tools {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-left: 16px;
  }
  .tool {
    font-size: 12.5px;
    color: #b4b7c0;
  }
  .tool-err summary {
    color: #f87171;
  }
  .tool summary {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 6px;
    border-radius: 6px;
    cursor: pointer;
    list-style: none;
  }
  .tool summary::-webkit-details-marker {
    display: none;
  }
  .tool summary:hover {
    background: rgba(255, 255, 255, 0.04);
  }
  .tool-icon {
    display: inline-flex;
    color: #7c808a;
    flex-shrink: 0;
  }
  .tool-icon.running {
    color: #fbbf24;
  }
  .tool-label {
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
    flex: 1;
    overflow: hidden;
  }
  .tool-chev {
    margin-left: auto;
    font-size: 13px;
    color: #6b7280;
    transition: transform 140ms ease;
    flex-shrink: 0;
  }
  .tool[open] > summary .tool-chev,
  .thinking[open] > summary .tool-chev {
    transform: rotate(90deg);
  }
  .tool-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #34d399;
    flex-shrink: 0;
  }
  .tool-dot.running {
    background: #fbbf24;
    animation: mm-pulse 1.2s ease-in-out infinite;
  }
  .tool-name {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11.5px;
    font-weight: 600;
    color: #d8dce4;
  }
  .tool-args {
    color: #8b8d96;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
    font-size: 11.5px;
  }
  .tool-dur {
    color: #6b7280;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .tool-out {
    margin: 8px 0 0;
    padding: 8px 10px;
    background: rgba(0, 0, 0, 0.35);
    border-radius: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11.5px;
    max-height: 200px;
    overflow: auto;
    white-space: pre-wrap;
  }
  .stream-cursor {
    display: inline-block;
    width: 6px;
    height: 14px;
    border-radius: 2px;
    background: #60a5fa;
    vertical-align: middle;
    animation: mm-pulse 0.9s ease-in-out infinite;
  }
  .working-indicator {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: #9aa0a6;
    padding: 2px 4px;
  }
  .pulse-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #60a5fa;
    animation: mm-pulse 1.2s ease-in-out infinite;
  }
  @keyframes mm-pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.35;
    }
  }
  .compact-divider {
    text-align: center;
    font-size: 11px;
    color: #8b949e;
    border-top: 1px dashed rgba(255, 255, 255, 0.14);
    padding-top: 6px;
  }
  .permissions {
    padding: 8px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-top: 1px solid rgba(255, 255, 255, 0.1);
  }
  .perm-card {
    background: rgba(251, 191, 36, 0.08);
    border: 1px solid rgba(251, 191, 36, 0.3);
    border-radius: 8px;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .perm-title {
    font-weight: 600;
    font-size: 13px;
  }
  .perm-detail {
    margin: 0;
    padding: 6px;
    background: rgba(0, 0, 0, 0.3);
    border-radius: 4px;
    font-size: 12px;
    white-space: pre-wrap;
  }
  .perm-reason {
    background: rgba(0, 0, 0, 0.25);
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 4px;
    color: inherit;
    padding: 4px 8px;
    font-size: 12px;
  }
  .perm-actions {
    display: flex;
    gap: 6px;
  }
  .err-bar {
    padding: 6px 12px;
    font-size: 12px;
    color: #fca5a5;
    background: rgba(239, 68, 68, 0.12);
  }
  .popover {
    margin: 0 14px 8px;
    padding: 14px;
    border-radius: 12px;
    background: #181a22;
    border: 1px solid rgba(255, 255, 255, 0.12);
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .pop-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pop-label {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: #8b8d96;
  }
  .model-option-list {
    max-height: 210px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .model-opt {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: rgba(255, 255, 255, 0.025);
    color: #d8dce4;
    text-align: left;
    cursor: pointer;
  }
  .model-opt:hover {
    background: rgba(255, 255, 255, 0.07);
  }
  .model-opt.active {
    background: rgba(37, 99, 235, 0.2);
    border-color: rgba(59, 130, 246, 0.45);
    color: #fff;
  }
  .model-opt-main {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
  }
  .model-opt-name {
    font-size: 12.5px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .model-opt-prov {
    font-size: 10.5px;
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.08);
    color: #9aa0a6;
    flex-shrink: 0;
  }
  .model-opt-check {
    display: inline-flex;
    color: #60a5fa;
    flex-shrink: 0;
  }
  .chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    font-size: 11.5px;
    padding: 5px 10px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.1);
    color: #c4c7ce;
    cursor: pointer;
  }
  .chip:hover {
    background: rgba(255, 255, 255, 0.1);
    color: #fff;
  }
  .chip.active {
    background: rgba(37, 99, 235, 0.3);
    border-color: rgba(59, 130, 246, 0.6);
    color: #fff;
  }
  .fork-item {
    text-align: left;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 6px;
    padding: 6px 8px;
    color: inherit;
    cursor: pointer;
    font-size: 12px;
  }
  .mentions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 0 14px 6px;
  }
  .mention-item {
    padding: 4px 8px;
    border-radius: 6px;
    font-size: 12px;
    color: #c5c9d4;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
  }
  .mention-item:hover,
  .mention-item.active {
    background: rgba(59, 130, 246, 0.22);
    border-color: rgba(96, 165, 250, 0.5);
    color: #fff;
  }
  .mention-empty {
    font-size: 12px;
    color: #7c808a;
    padding: 4px 2px;
  }
  .slash-popover {
    border-radius: 12px;
    background: #181a22;
    border: 1px solid rgba(255, 255, 255, 0.12);
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
    overflow: hidden;
    margin-bottom: 4px;
  }
  .slash-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    font-size: 11px;
  }
  .slash-title {
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #8b8d96;
  }
  .slash-kbd {
    color: #6b7280;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10.5px;
  }
  .slash-list {
    max-height: 240px;
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .slash-item {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: #d8dce4;
    text-align: left;
    cursor: pointer;
  }
  .slash-item:hover,
  .slash-item.active {
    background: rgba(37, 99, 235, 0.2);
    border-color: rgba(59, 130, 246, 0.4);
    color: #fff;
  }
  .slash-main {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }
  .slash-name {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12.5px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .slash-desc {
    font-size: 11.5px;
    color: #8b8d96;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .slash-item.active .slash-desc {
    color: #b4c6e7;
  }
  .slash-kind {
    font-size: 10.5px;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.07);
    color: #9aa0a6;
    flex-shrink: 0;
  }
  .slash-kind-skill {
    background: rgba(167, 139, 250, 0.16);
    color: #c4b5fd;
  }
  .slash-kind-builtin {
    background: rgba(52, 211, 153, 0.14);
    color: #6ee7b7;
  }
  .composer {
    padding: 10px 14px 14px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .composer-box {
    display: flex;
    flex-direction: column;
    background: #16181f;
    border: 1px solid rgba(255, 255, 255, 0.11);
    border-radius: 14px;
    box-shadow: 0 6px 22px rgba(0, 0, 0, 0.28);
    transition:
      border-color 140ms ease,
      box-shadow 140ms ease;
  }
  .composer-box:focus-within {
    border-color: rgba(76, 141, 255, 0.55);
    box-shadow:
      0 6px 24px rgba(0, 0, 0, 0.35),
      0 0 0 2px rgba(76, 141, 255, 0.14);
  }
  .composer-box.shell-mode,
  .composer-box.shell-mode:focus-within {
    border-color: rgba(52, 211, 153, 0.6);
    box-shadow:
      0 6px 24px rgba(0, 0, 0, 0.35),
      0 0 0 2px rgba(52, 211, 153, 0.15);
  }
  .composer-box.dragging {
    border-style: dashed;
    border-color: rgba(96, 165, 250, 0.75);
    background: rgba(37, 99, 235, 0.08);
  }
  .att-thumb {
    width: 22px;
    height: 22px;
    border-radius: 4px;
    object-fit: cover;
    flex-shrink: 0;
  }
  .shell-banner {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 7px 14px 0;
    font-size: 11px;
    font-weight: 500;
    color: #6ee7b7;
  }
  .shell-icon {
    display: inline-flex;
  }
  .att-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 10px 12px 0;
  }
  .att-chip {
    font-size: 11.5px;
    background: rgba(255, 255, 255, 0.07);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 6px;
    padding: 2px 7px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  textarea {
    width: 100%;
    box-sizing: border-box;
    resize: none;
    overflow-y: hidden;
    background: transparent;
    border: none;
    outline: none;
    color: inherit;
    padding: 12px 14px 6px;
    font-family: inherit;
    font-size: 13.5px;
    line-height: 1.5;
    min-height: 44px;
  }
  textarea::placeholder {
    color: #6b7280;
  }
  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px 9px;
  }
  .toolbar-left,
  .toolbar-right {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .file-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    color: #9aa0a6;
    cursor: pointer;
    flex-shrink: 0;
  }
  .file-btn:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #e8eaed;
  }
  .choice-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .choice-opt {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: rgba(255, 255, 255, 0.025);
    color: #d8dce4;
    text-align: left;
    cursor: pointer;
  }
  .choice-opt:hover {
    background: rgba(255, 255, 255, 0.07);
  }
  .choice-opt.active {
    background: rgba(37, 99, 235, 0.2);
    border-color: rgba(59, 130, 246, 0.45);
    color: #fff;
  }
  .choice-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex: 1;
    min-width: 0;
  }
  .choice-title {
    font-size: 12.5px;
    font-weight: 600;
  }
  .choice-desc {
    font-size: 11px;
    color: #8b8d96;
  }
  .effort-bars {
    display: inline-flex;
    align-items: flex-end;
    gap: 2px;
    height: 11px;
    flex-shrink: 0;
  }
  .effort-bars .bar {
    width: 2.5px;
    border-radius: 1px;
    background: rgba(255, 255, 255, 0.2);
  }
  .effort-bars .b1 {
    height: 4px;
  }
  .effort-bars .b2 {
    height: 7px;
  }
  .effort-bars .b3 {
    height: 11px;
  }
  .effort-bars .bar.on {
    background: #60a5fa;
  }
  .perm-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .perm-dot-auto {
    background: #34d399;
  }
  .perm-dot-manual {
    background: #fbbf24;
  }
  .perm-dot-plan {
    background: #a78bfa;
  }
  .pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    box-sizing: border-box;
    font-size: 11.5px;
    padding: 0 8px;
    border-radius: 7px;
    background: transparent;
    border: 1px solid transparent;
    color: #b4b7c0;
    cursor: pointer;
    flex-shrink: 0;
  }
  .pill-btn:hover:not(:disabled),
  .pill-btn.active {
    background: rgba(255, 255, 255, 0.08);
    border-color: rgba(255, 255, 255, 0.1);
    color: #e8eaed;
  }
  .model-btn {
    max-width: 155px;
  }
  .model-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .model-chev {
    display: inline-flex;
    opacity: 0.7;
    flex-shrink: 0;
  }
  .perm-mode-auto {
    color: #6ee7b7;
  }
  .perm-mode-manual {
    color: #fcd34d;
  }
  .perm-mode-plan {
    color: #c4b5fd;
  }
  .btn-primary {
    background: #2563eb;
    color: #fff;
    border: none;
    border-radius: 8px;
    padding: 5px 12px;
    font-size: 12px;
    cursor: pointer;
  }
  .send-btn,
  .stop-btn {
    width: 30px;
    height: 30px;
    padding: 0;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .send-btn:hover:not(:disabled) {
    background: #3b82f6;
  }
  .btn-secondary {
    background: rgba(255, 255, 255, 0.08);
    color: inherit;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 8px;
    padding: 5px 10px;
    font-size: 12px;
    cursor: pointer;
  }
  .btn-danger {
    background: #dc2626;
    color: #fff;
    border: none;
    border-radius: 8px;
    padding: 5px 12px;
    font-size: 12px;
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .composer-box.expanded textarea {
    min-height: 200px;
    max-height: 45vh;
  }
  .card-ref-chip {
    background: var(--mm-accent-soft);
    border-color: var(--mm-accent);
  }
  .queue-bar {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px 10px;
    border-radius: 10px;
    border: 1px solid var(--mm-border-strong);
    background: var(--mm-surface);
    font-size: 11.5px;
  }
  .queue-label {
    color: var(--mm-muted);
    font-weight: 600;
  }
  .queue-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .queue-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    padding: 3px 8px;
    border-radius: 6px;
    background: var(--mm-raised);
    color: var(--mm-text);
  }
  .queue-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 220px;
  }
  .queue-chip button {
    border: 0;
    background: transparent;
    color: var(--mm-muted);
    cursor: pointer;
    padding: 0 2px;
  }
  .snippet-popover {
    width: min(360px, calc(100% - 28px));
  }
  .snippet-list {
    max-height: 200px;
    overflow-y: auto;
  }
  .snippet-row {
    display: flex;
    align-items: stretch;
    gap: 4px;
  }
  .snippet-opt {
    flex: 1;
    min-width: 0;
  }
  .snippet-del {
    flex: none;
    border: 0;
    background: transparent;
    color: var(--mm-muted);
    padding: 0 8px;
    cursor: pointer;
  }
  .snippet-del:hover {
    color: var(--mm-danger);
  }
  .snippet-add {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--mm-border);
  }
  .snippet-add input {
    padding: 5px 8px;
    border-radius: 6px;
    border: 1px solid var(--mm-border-strong);
    background: var(--mm-bg);
    color: var(--mm-text);
    font-size: 12px;
  }
  .snippet-var-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0 12px 8px;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--mm-accent);
    background: var(--mm-surface);
    font-size: 12px;
  }
  .snippet-var-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-weight: 600;
    color: var(--mm-text);
  }
  .snippet-var-close {
    border: 0;
    background: transparent;
    color: var(--mm-muted);
    cursor: pointer;
    font-size: 14px;
  }
  .snippet-var-fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 8px;
  }
  .snippet-var-field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    color: var(--mm-muted);
    font-size: 11px;
  }
  .snippet-var-field input {
    padding: 5px 8px;
    border-radius: 6px;
    border: 1px solid var(--mm-border-strong);
    background: var(--mm-bg);
    color: var(--mm-text);
    font-size: 12px;
  }
  .snippet-var-actions {
    display: flex;
    gap: 6px;
    justify-content: flex-end;
  }
  .snippet-var-actions button {
    padding: 4px 10px;
    border-radius: 6px;
    border: 1px solid var(--mm-border-strong);
    background: var(--mm-raised);
    color: var(--mm-text);
    font-size: 12px;
    cursor: pointer;
  }
  .snippet-var-actions button.btn-primary {
    border-color: var(--mm-accent);
    background: var(--mm-accent);
    color: #fff;
  }
  .bookmark-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    border-bottom: 1px solid var(--mm-border);
    background: var(--mm-surface);
    font-size: 11.5px;
    overflow-x: auto;
  }
  .bookmark-bar-label {
    flex: none;
    color: var(--mm-warn);
    font-weight: 600;
  }
  .bookmark-chips {
    display: flex;
    gap: 6px;
    min-width: 0;
  }
  .bookmark-chip {
    flex: none;
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid var(--mm-border-strong);
    background: var(--mm-raised);
    color: var(--mm-text);
    font-size: 11px;
    cursor: pointer;
  }
  .bookmark-chip:hover {
    border-color: var(--mm-accent);
  }
  .bookmark-btn.active {
    color: var(--mm-warn);
  }
  .selection-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 12px 6px;
    padding: 6px 10px;
    border-radius: 8px;
    border: 1px solid var(--mm-accent);
    background: var(--mm-surface);
    font-size: 11.5px;
  }
  .selection-preview {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--mm-muted);
  }
  .selection-bar button {
    flex: none;
    padding: 3px 8px;
    border-radius: 5px;
    border: 1px solid var(--mm-border-strong);
    background: var(--mm-raised);
    color: var(--mm-text);
    font-size: 11px;
    cursor: pointer;
  }
`;
