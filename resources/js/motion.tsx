import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';

const reducedMotion = () =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Engraved guilloché rosette, the security pattern printed on banknotes.
 * It is cut into the plate on first paint and bends like a lens toward the
 * pointer. Its parent receives --mx/--my (0–1) so CSS can move the foil strip.
 */
export function Guilloche({
    className = '',
    rings = 26,
}: {
    className?: string;
    rings?: number;
}) {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        const host = canvas?.parentElement;
        if (!canvas || !ctx || !host) return;
        const still = reducedMotion();
        const pointer = { x: 0.62, y: 0.4, tx: 0.62, ty: 0.4, lens: 0, target: 0 };
        let width = 0;
        let height = 0;
        let frame = 0;
        let visible = true;
        const born = performance.now();
        const steps = 260;

        function draw(now: number) {
            if (!ctx) return;
            ctx.clearRect(0, 0, width, height);
            const cx = width / 2;
            const cy = height / 2;
            const radius = Math.min(width, height) * 0.47;
            if (radius <= 0) return;
            const angle = Math.atan2(pointer.y * height - cy, pointer.x * width - cx);
            const reach =
                Math.hypot(pointer.x * width - cx, pointer.y * height - cy) / radius;
            const phase = (now - born) * 0.00009 + pointer.x * 0.8;
            const engrave = still ? 1 : Math.min(1, (now - born) / 1900);
            const foil = ctx.createLinearGradient(0, 0, width, height);
            const hue = pointer.x * 0.5 + pointer.y * 0.5;
            ['#7fe3d4', '#b9a6ff', '#ffd38a', '#8fd0ff'].forEach((color, index) =>
                foil.addColorStop((index / 3 + hue) % 1, color),
            );
            ctx.lineWidth = 0.8;
            for (let ring = 0; ring < rings; ring++) {
                const share = ring / (rings - 1);
                const base = radius * (0.2 + 0.8 * share);
                const cut = Math.max(0, Math.min(1, engrave * 1.7 - share * 0.7));
                if (!cut) continue;
                ctx.beginPath();
                for (let step = 0; step <= steps * cut; step++) {
                    const theta = (step / steps) * Math.PI * 2;
                    const turn = Math.atan2(
                        Math.sin(theta - angle),
                        Math.cos(theta - angle),
                    );
                    const r =
                        base +
                        radius * 0.034 * Math.sin(14 * theta + phase * 7 + ring * 0.42) +
                        radius * 0.018 * Math.sin(5 * theta - phase * 5 + share * 3) +
                        pointer.lens *
                            radius *
                            0.075 *
                            Math.exp(-(turn * turn) / 0.16) *
                            Math.exp(-((base / radius - reach) ** 2) / 0.04);
                    const x = cx + r * Math.cos(theta);
                    const y = cy + r * Math.sin(theta);
                    if (step) ctx.lineTo(x, y);
                    else ctx.moveTo(x, y);
                }
                ctx.strokeStyle =
                    ring % 4 === 1 ? foil : `rgba(226, 233, 245, ${0.1 + share * 0.2})`;
                ctx.stroke();
            }
        }

        function tick(now: number) {
            frame = 0;
            pointer.x += (pointer.tx - pointer.x) * 0.12;
            pointer.y += (pointer.ty - pointer.y) * 0.12;
            pointer.lens += (pointer.target - pointer.lens) * 0.08;
            draw(now);
            const settling =
                Math.abs(pointer.tx - pointer.x) > 0.001 ||
                Math.abs(pointer.ty - pointer.y) > 0.001 ||
                Math.abs(pointer.target - pointer.lens) > 0.002 ||
                now - born < 1900;
            // Idle plates cost nothing: the loop only runs while something moves.
            if (settling && visible) frame = requestAnimationFrame(tick);
        }
        const wake = () => {
            if (still) draw(performance.now());
            else if (!frame && visible) frame = requestAnimationFrame(tick);
        };
        function resize() {
            if (!canvas || !ctx) return;
            const box = canvas.getBoundingClientRect();
            const ratio = Math.min(window.devicePixelRatio || 1, 2);
            width = box.width;
            height = box.height;
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(height * ratio);
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
            draw(performance.now());
            wake();
        }
        function move(event: PointerEvent) {
            const box = canvas!.getBoundingClientRect();
            const hostBox = host!.getBoundingClientRect();
            pointer.tx = (event.clientX - box.left) / (box.width || 1);
            pointer.ty = (event.clientY - box.top) / (box.height || 1);
            pointer.target = 1;
            host!.style.setProperty(
                '--mx',
                ((event.clientX - hostBox.left) / (hostBox.width || 1)).toFixed(3),
            );
            host!.style.setProperty(
                '--my',
                ((event.clientY - hostBox.top) / (hostBox.height || 1)).toFixed(3),
            );
            wake();
        }
        function leave() {
            pointer.target = 0;
            wake();
        }
        const observer = new ResizeObserver(resize);
        observer.observe(canvas);
        const sight = new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
            if (visible) wake();
        });
        sight.observe(canvas);
        host.addEventListener('pointermove', move);
        host.addEventListener('pointerdown', move);
        host.addEventListener('pointerleave', leave);
        return () => {
            cancelAnimationFrame(frame);
            observer.disconnect();
            sight.disconnect();
            host.removeEventListener('pointermove', move);
            host.removeEventListener('pointerdown', move);
            host.removeEventListener('pointerleave', leave);
        };
    }, [rings]);
    return <canvas ref={ref} className={`guilloche ${className}`} aria-hidden="true" />;
}

/**
 * A mechanical counter. Every digit is a reel that rolls to its place, right
 * to left. The text it lands on is exactly `value`: nothing is interpolated,
 * so money never shows a rounded in-between amount.
 */
export function Odometer({ value, className = '' }: { value: string; className?: string }) {
    const [shown, setShown] = useState(() =>
        reducedMotion() ? value : value.replace(/\d/g, '0'),
    );
    useEffect(() => {
        // A timer, not rAF: a background tab must never be left showing zeros.
        const id = setTimeout(() => setShown(value), 40);
        return () => clearTimeout(id);
    }, [value]);
    const characters = shown.split('');
    return (
        <span className={`odometer ${className}`}>
            <span className="sr-only">{value}</span>
            <span className="odometer-reels" aria-hidden="true">
                {characters.map((character, index) => {
                    const fromRight = characters.length - index;
                    return /\d/.test(character) ? (
                        <span
                            key={fromRight}
                            className="odometer-column"
                            style={{ '--digit': character, '--place': fromRight } as CSSProperties}
                        >
                            <span className="odometer-reel">
                                {'0123456789'.split('').map((digit) => (
                                    <span key={digit}>{digit}</span>
                                ))}
                            </span>
                        </span>
                    ) : (
                        <span key={fromRight} className="odometer-mark">
                            {character}
                        </span>
                    );
                })}
            </span>
        </span>
    );
}

const stampTargets =
    '.btn, .action-buttons > button, .transaction-row, .nav-item, .auth-tabs button, .segment-control button, .focus-link, .admin-transaction';

/** Presses leave a seal impression: a guilloché ring stamped where you touched. */
export function useSealPress() {
    useEffect(() => {
        function press(event: PointerEvent) {
            if (event.button !== 0 || reducedMotion()) return;
            const target = (event.target as Element | null)?.closest<HTMLElement>(
                stampTargets,
            );
            if (!target || target.matches(':disabled')) return;
            const box = target.getBoundingClientRect();
            const seal = document.createElement('span');
            const size = Math.max(36, Math.min(110, Math.max(box.width, box.height) * 0.9));
            seal.className = 'seal-press';
            seal.style.cssText = `left:${event.clientX - box.left - size / 2}px;top:${event.clientY - box.top - size / 2}px;width:${size}px;height:${size}px`;
            target.appendChild(seal);
            seal.addEventListener('animationend', () => seal.remove(), { once: true });
        }
        document.addEventListener('pointerdown', press);
        return () => document.removeEventListener('pointerdown', press);
    }, []);
}

/**
 * Bookmark ribbon behind the active navigation item. Measured against the
 * nav itself (the ribbon's positioned parent), never against offsetParent.
 */
export function useRibbon(nav: RefObject<HTMLElement | null>, active: string) {
    useLayoutEffect(() => {
        const list = nav.current;
        if (!list) return;
        const ribbon = list.querySelector<HTMLElement>('.nav-ribbon');
        function place() {
            const item = list!.querySelector<HTMLElement>('[aria-current="page"]');
            if (!ribbon || !item) return;
            const outer = list!.getBoundingClientRect();
            const inner = item.getBoundingClientRect();
            const first = ribbon.style.opacity !== '1';
            if (first) ribbon.style.transition = 'none';
            ribbon.style.transform = `translate(${inner.left - outer.left}px, ${inner.top - outer.top}px)`;
            ribbon.style.width = `${inner.width}px`;
            ribbon.style.height = `${inner.height}px`;
            ribbon.style.opacity = '1';
            if (first) requestAnimationFrame(() => (ribbon.style.transition = ''));
        }
        place();
        const observer = new ResizeObserver(place);
        observer.observe(list);
        return () => observer.disconnect();
    }, [nav, active]);
}
