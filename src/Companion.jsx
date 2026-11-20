import { useEffect, useId, useRef, useState } from 'react';
import { Bot } from './Bot.jsx';
import './companion.css';

const reactions = [
  { type: 'hop', label: 'Ready when you are.' },
  { type: 'scan', label: 'What are we looking for?' },
  { type: 'spark', label: 'Let’s build something.' },
];

const touchHintKey = 'cloudhand.companion.touched';

function usedTouchHint() {
  try { return sessionStorage.getItem(touchHintKey) === 'true'; }
  catch { return false; }
}

const directions = { ArrowLeft: [-18, 0], ArrowRight: [18, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export default function Companion({ agent, variant = 0, paused = false, attention = 'idle', compact = false, greeting }) {
  const helpId = useId();
  const stage = useRef(null);
  const control = useRef(null);
  const drag = useRef(null);
  const placement = useRef({ x: 0, y: 0 });
  const suppressClick = useRef(false);
  const timer = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [interacted, setInteracted] = useState(usedTouchHint);
  const [reaction, setReaction] = useState(null);
  const personality = reactions[variant % reactions.length];
  const response = reaction ? (greeting ?? personality.label) : '';

  function dismissHint() {
    if (compact || interacted) return;
    setInteracted(true);
    try { sessionStorage.setItem(touchHintKey, 'true'); }
    catch { /* The hint stays dismissed while this companion is visible. */ }
  }

  function move(x, y) {
    const button = control.current;
    const container = stage.current;
    if (!button || !container) return;
    const edge = Math.max(0, Math.min(220, (container.clientWidth - button.offsetWidth - 24) / 2));
    placement.current = { x: clamp(x, -edge, edge), y: clamp(y, -24, 12) };
    button.style.transform = `translate3d(${placement.current.x}px, ${placement.current.y}px, 0)`;
  }

  useEffect(() => {
    setReaction(null);
    return () => window.clearTimeout(timer.current);
  }, [agent?.id]);

  useEffect(() => {
    if (compact) return undefined;
    const observer = new ResizeObserver(() => move(placement.current.x, placement.current.y));
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, [compact]);

  useEffect(() => {
    const button = control.current;
    const figure = button.querySelector('.companion-figure');
    const preferences = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
    if (compact || paused || attention !== 'idle') return undefined;
    let frame = 0;
    const resetTilt = () => {
      cancelAnimationFrame(frame);
      figure.style.transform = '';
    };
    function track(event) {
      if (event.pointerType !== 'mouse' || !preferences.matches || drag.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = button.getBoundingClientRect();
        const x = event.clientX - (rect.left + rect.width / 2);
        const y = event.clientY - (rect.top + rect.height / 2);
        const influence = Math.max(0, 1 - Math.hypot(x, y) / 210);
        figure.style.transform = influence > 0
          ? `perspective(280px) rotateX(${clamp(-y * 0.15, -13, 13) * influence}deg) rotateY(${clamp(x * 0.15, -15, 15) * influence}deg)`
          : '';
      });
    }
    window.addEventListener('pointermove', track, { passive: true });
    document.documentElement.addEventListener('pointerleave', resetTilt);
    preferences.addEventListener('change', resetTilt);
    return () => {
      window.removeEventListener('pointermove', track);
      document.documentElement.removeEventListener('pointerleave', resetTilt);
      preferences.removeEventListener('change', resetTilt);
      resetTilt();
    };
  }, [paused, attention, compact]);

  function startDrag(event) {
    if (compact || !event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    drag.current = {
      id: event.pointerId, startX: event.clientX, startY: event.clientY,
      position: { ...placement.current }, moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handleDrag(event) {
    const current = drag.current;
    if (current?.id !== event.pointerId) return;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (!current.moved && Math.hypot(dx, dy) < 6) return;
    if (!current.moved) {
      current.moved = true;
      setDragging(true);
      dismissHint();
      control.current.querySelector('.companion-figure').style.transform = '';
      setReaction(null);
    }
    move(current.position.x + dx, current.position.y + dy);
  }

  function endDrag(event) {
    const current = drag.current;
    if (current?.id !== event.pointerId) return;
    suppressClick.current = current.moved;
    drag.current = null;
    setDragging(false);
  }

  function greet(event) {
    if (event.detail > 0 && suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    dismissHint();
    setReaction({ type: personality.type, id: Date.now() });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setReaction(null), 1800);
  }

  function handleKey(event) {
    if (compact) return;
    if (event.key === 'Home') {
      event.preventDefault();
      move(0, 0);
    } else if (directions[event.key]) {
      const [x, y] = directions[event.key];
      event.preventDefault();
      move(placement.current.x + x, placement.current.y + y);
    }
  }

  return (
    <div className={`companion-stage${compact ? ' companion-stage--compact' : ''}`} ref={stage} style={{ '--companion-color': agent?.accent || '#7768e8' }} data-paused={paused} data-attention={attention}>
      {!compact && <p className="sr-only" id={helpId}>Press Enter or Space to greet. Use the arrow keys to move and Home to return to the center.</p>}
      <button ref={control} className="companion" type="button" aria-label={compact ? `Check task status with ${agent?.name || 'your companion'}` : `Greet ${agent?.name || 'your companion'}`}
        aria-describedby={compact ? undefined : helpId} data-dragging={dragging} data-interacted={interacted}
        onPointerDown={startDrag} onPointerMove={handleDrag} onPointerUp={endDrag} onPointerCancel={endDrag}
        onLostPointerCapture={endDrag} onClick={greet} onKeyDown={handleKey}>
        <span className="companion-tip" aria-hidden="true">{compact ? 'Check task status' : <>
          <span>Tap or drag</span><span>Space to greet · Arrows to move</span>
        </>}</span>
        <span className="companion-ground" />
        <span className="companion-figure">
          <span className="companion-idle">
            <span className="companion-bot" key={reaction?.id ?? 'rest'} data-reaction={reaction?.type} aria-hidden="true"><Bot variant={variant} size={92} /></span>
            {attention === 'file' && <svg className="companion-paper" width="25" height="24" viewBox="0 0 25 24" aria-hidden="true">
              <path d="M6 2.5h8l5 5V20a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4a1.5 1.5 0 0 1 1-1.5Z" fill="#fff8ed" stroke="#654968" strokeWidth="1.4" />
              <path d="M14 3v5h4.5M8.5 12h7M8.5 16h5" fill="none" stroke="#9f6c85" strokeWidth="1.2" strokeLinecap="round" />
            </svg>}
          </span>
        </span>
        {reaction && <span className="companion-reply" aria-hidden="true">{response}</span>}
      </button>
      <span className="sr-only" role="status">{response}</span>
    </div>
  );
}
