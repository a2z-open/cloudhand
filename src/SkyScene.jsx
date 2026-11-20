import { useLayoutEffect, useRef } from 'react';
import './sky-scene.css';

export default function SkyScene({ paused = false }) {
  const skyPlane = useRef(null);

  useLayoutEffect(() => {
    const plane = skyPlane.current;
    if (paused) {
      const position = window.getComputedStyle(plane).transform;
      plane.style.transition = 'none';
      plane.style.transform = position;
      return;
    }

    plane.style.removeProperty('transition');
    const pointerMotion = window.matchMedia('(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)');
    let frame = 0;

    function movePlane(event) {
      if (event.pointerType !== 'mouse') return;
      const x = (event.clientX / window.innerWidth - 0.5) * -22;
      const y = (event.clientY / window.innerHeight - 0.5) * -14;
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        plane.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      });
    }

    function centerPlane() {
      window.cancelAnimationFrame(frame);
      plane.style.removeProperty('transform');
    }

    function setupPointer() {
      window.removeEventListener('pointermove', movePlane);
      document.documentElement.removeEventListener('pointerleave', centerPlane);
      window.removeEventListener('blur', centerPlane);
      if (pointerMotion.matches) {
        window.addEventListener('pointermove', movePlane, { passive: true });
        document.documentElement.addEventListener('pointerleave', centerPlane);
        window.addEventListener('blur', centerPlane);
      } else {
        centerPlane();
      }
    }

    setupPointer();
    pointerMotion.addEventListener('change', setupPointer);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', movePlane);
      document.documentElement.removeEventListener('pointerleave', centerPlane);
      window.removeEventListener('blur', centerPlane);
      pointerMotion.removeEventListener('change', setupPointer);
    };
  }, [paused]);

  return (
    <div className="sky-scene" data-paused={paused} aria-hidden="true">
      <div className="sky-scene__plane" ref={skyPlane}>
        <div className="sky-scene__panorama" />
      </div>
      <div className="sky-scene__detail sky-scene__detail--west">
        <SkyBirds />
      </div>
      <div className="sky-scene__detail sky-scene__detail--east">
        <SkyBirds />
      </div>
    </div>
  );
}

function SkyBirds() {
  return (
    <svg viewBox="0 0 31 13" width="31" height="13" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1 5c2.4 0 4.4 1 5.3 2.9C7.4 6.1 9.3 5 12 5m6-3c2.1 0 3.6.9 4.5 2.4C23.5 2.9 24.9 2 27 2m-9 8c1.3 0 2.3.5 3 1.5.6-1 1.7-1.5 3-1.5" />
    </svg>
  );
}
