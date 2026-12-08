/**
 * Deterministic iFlow layout planner for SAP Integration Suite `.iflw` diagrams.
 *
 * Port of cpi-ai-viewer `src/engine/iflow-arranger-engine.js`
 * (https://github.com/david10ten/cpi-ai-viewer), itself adapted from Yee SAP CPI
 * Tools (`iflow-arranger.js`). Pure computation: no DOM, no UI, no I/O.
 *
 * Internal model objects are the symbol/object tables produced by bpmn-adapter.ts
 * (`{ contents: { [id]: { isShape | isEdge, object, x, y, width, height, points, ... } } }`).
 * They are typed loosely (`any`) on purpose: the planner mutates them freely, exactly as
 * the reference does.
 */

import { measureTextWidth, wordWrapText } from './text-metrics';

export { measureTextWidth, wordWrapText };

/** Layout settings accepted by the compiler. Every key is optional; omitted keys use defaults. */
export interface LayoutSettings {
    stepGap: number;
    minWidth: number;
    maxWidth: number;
    uniformWidth: boolean;
    stepHeight: number;
    maxLines: number;
    labelPadding: number;
    branchGap: number;
    processGapHorizontal: number;
    processGapVertical: number;
    processPadding: number;
    exsubAlignment: 'left' | 'center' | 'right' | 'space';
    exsubMinWidth: number;
    receiverGap: number;
    receiverWidth: number;
    receiverHeight: number;
    receiverStackGap: number;
    /** 'above' = receivers stacked above the process (default); 'right' and 'nearest' also supported. */
    receiverPlacement: 'right' | 'above' | 'nearest';
    fitText: boolean;
    hierarchy: boolean;
    traversalOrder: 'breadth' | 'depth';
    processDirection: 'vertical' | 'horizontal';
    levelPacking: 'rows' | 'wrap' | 'tiles';
    layoutWidth: number;
    maxProcessesPerRow: number;
    hierarchyAlignment: 'left' | 'center' | 'right';
    indentHierarchy: boolean;
    hierarchyIndent: number;
    snake: boolean;
    snakeStraight: boolean;
    snakeToEnd: boolean;
    snakeBetween: boolean;
    snakeStyle: 'alternating' | 'return';
    stepsPerRow: number;
}

/** Defaults. Evidence: cpi-ai-viewer iflow-arranger-engine.js DEFAULT_SETTINGS (receiverPlacement 'above', receiverGap 50). */
export const DEFAULT_LAYOUT_SETTINGS: Readonly<LayoutSettings> = Object.freeze({
    stepGap: 60,
    minWidth: 100,
    maxWidth: 240,
    uniformWidth: false,
    stepHeight: 60,
    maxLines: 2,
    labelPadding: 24,
    branchGap: 40,
    processGapHorizontal: 40,
    processGapVertical: 100,
    processPadding: 25,
    exsubAlignment: 'center',
    exsubMinWidth: 400,
    receiverGap: 50,
    receiverWidth: 100,
    receiverHeight: 140,
    receiverStackGap: 24,
    receiverPlacement: 'above',
    fitText: true,
    hierarchy: true,
    traversalOrder: 'breadth',
    processDirection: 'vertical',
    levelPacking: 'rows',
    layoutWidth: 0,
    maxProcessesPerRow: 0,
    hierarchyAlignment: 'left',
    indentHierarchy: false,
    hierarchyIndent: 100,
    snake: false,
    snakeStraight: true,
    snakeToEnd: false,
    snakeBetween: false,
    snakeStyle: 'alternating',
    stepsPerRow: 5
});

const CLAMPS: Partial<Record<keyof LayoutSettings, [number, number]>> = {
    stepGap: [10, 300],
    minWidth: [100, 600],
    maxWidth: [100, 600],
    stepHeight: [30, 200],
    maxLines: [1, 3],
    labelPadding: [0, 200],
    branchGap: [10, 240],
    processGapHorizontal: [10, 240],
    processGapVertical: [10, 240],
    processPadding: [10, 200],
    exsubMinWidth: [100, 3000],
    receiverGap: [10, 400],
    receiverWidth: [40, 400],
    receiverHeight: [40, 400],
    receiverStackGap: [4, 200],
    layoutWidth: [-4, 4],
    maxProcessesPerRow: [0, 4],
    hierarchyIndent: [20, 400],
    stepsPerRow: [2, 20]
};

const ENUMS: Partial<Record<keyof LayoutSettings, string[]>> = {
    exsubAlignment: ['left', 'center', 'right', 'space'],
    receiverPlacement: ['right', 'above', 'nearest'],
    traversalOrder: ['breadth', 'depth'],
    processDirection: ['vertical', 'horizontal'],
    levelPacking: ['rows', 'wrap', 'tiles'],
    hierarchyAlignment: ['left', 'center', 'right'],
    snakeStyle: ['alternating', 'return']
};

/**
 * Merges caller overrides onto the defaults, clamping numbers and validating enums.
 * Unknown / malformed values fall back to the default for that key.
 * Throws only for a contradictory configuration (maxWidth < minWidth with fitText).
 */
export function normalizeSettings(raw: Partial<Record<keyof LayoutSettings, unknown>> | null | undefined = {}): LayoutSettings {
    const input: Record<string, any> = raw && typeof raw === 'object' ? raw : {};
    const cfg: Record<string, any> = { ...DEFAULT_LAYOUT_SETTINGS };

    if (input.processGap != null) {
        if (input.processGapHorizontal == null) cfg.processGapHorizontal = Number(input.processGap);
        if (input.processGapVertical == null) cfg.processGapVertical = Number(input.processGap);
    }

    for (const [k, defVal] of Object.entries(DEFAULT_LAYOUT_SETTINGS)) {
        const value = input[k];
        if (value === undefined || value === null || value === '') continue;
        if (typeof defVal === 'boolean') {
            if (typeof value === 'boolean') cfg[k] = value;
            else if (value === 'true' || value === '1') cfg[k] = true;
            else if (value === 'false' || value === '0') cfg[k] = false;
        } else if (typeof defVal === 'number') {
            const n = Number(value);
            if (Number.isFinite(n)) {
                const range = CLAMPS[k as keyof LayoutSettings];
                cfg[k] = range ? Math.max(range[0], Math.min(range[1], n)) : n;
            }
        } else if (typeof defVal === 'string') {
            const s = String(value);
            const allowed = ENUMS[k as keyof LayoutSettings];
            cfg[k] = allowed ? (allowed.includes(s) ? s : defVal) : s;
        }
    }

    cfg.maxLines = Math.round(cfg.maxLines);
    cfg.stepsPerRow = Math.round(cfg.stepsPerRow);
    cfg.maxProcessesPerRow = Math.round(cfg.maxProcessesPerRow);

    if (cfg.fitText && cfg.maxWidth < cfg.minWidth) {
        throw new Error('Maximum width must be at least the minimum width.');
    }
    return cfg as LayoutSettings;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

const stable = (v: unknown): string => JSON.stringify(v, function (_key, x) {
    return x && typeof x === 'object' && !Array.isArray(x)
        ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]]))
        : x;
});

const points = (p: number[][]): string => p.map(q => q.map(v => Math.round(v * 100) / 100).join(',')).join(' ');
const parse = (s: unknown): number[][] => String(s || '').trim().split(/\s+/).filter(Boolean).map(p => p.split(',').map(Number));

function layoutWidthFactor(value: number): number {
    return [0.4, 0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95, 1, 1.15, 1.35, 1.6, 2][
        Math.max(0, Math.min(12, Number(value) < 0 ? Math.round(Number(value) * 2) + 8 : Math.round(Number(value) || 0) + 8))
    ];
}

function isShape(id: string, s: any): boolean {
    return Boolean(s?.isShape || id.startsWith('BPMNShape_'));
}

function isEdge(id: string, l: any): boolean {
    return Boolean(l?.isEdge || id.startsWith('BPMNEdge_'));
}

function isFlowType(model: any, id: string, symbol: any, type: string): boolean {
    if (!isEdge(id, symbol)) return false;
    const symbolClass = symbol.classDefinition;
    const objectClass = model[symbol.object]?.classDefinition;
    if (symbolClass || objectClass) {
        return symbolClass === 'sap.bpm.modelling.ui.' + type + 'Symbol' || objectClass === 'sap.bpm.modelling.' + type;
    }
    return id.startsWith('BPMNEdge_' + type + '_');
}

function isGateway(id: string, m: any): boolean {
    return m[id]?.classDefinition === 'sap.bpm.modelling.ui.GatewaySymbol' || id.includes('Gateway_');
}

function isEndEvent(id: string, m: any): boolean {
    return m[id]?.classDefinition === 'sap.bpm.modelling.ui.EndEventSymbol' || id.includes('EndEvent_');
}

function isStartEvent(id: string, m: any): boolean {
    return m[id]?.classDefinition === 'sap.bpm.modelling.ui.StartEventSymbol' || id.includes('StartEvent_');
}

function orderCallHierarchy(pools: any[], children: Map<string, string[]>, mode: string): any[] {
    const byId = new Map(pools.map(p => [p.id, p]));
    const seen = new Set<string>();
    const result: any[] = [];

    const visit = (id: string, depth: number, parentId: string | null): void => {
        if (seen.has(id)) return;
        seen.add(id);
        const p = byId.get(id);
        p.depth = depth;
        p.parentId = parentId;
        result.push(p);
        for (const child of children.get(id) || []) visit(child, depth + 1, id);
    };

    const breadth = (roots: any[]): void => {
        const queue: { id: string; depth: number; parentId: string | null }[] =
            roots.map(p => ({ id: p.id, depth: 0, parentId: null }));
        for (let i = 0; i < queue.length; i++) {
            const item = queue[i];
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            const p = byId.get(item.id);
            p.depth = item.depth;
            p.parentId = item.parentId;
            result.push(p);
            for (const child of children.get(p.id) || []) {
                if (!seen.has(child)) queue.push({ id: child, depth: p.depth + 1, parentId: p.id });
            }
        }
    };

    const roots = pools.filter(p => p.main);
    if (mode === 'breadth') breadth(roots);
    else roots.forEach(p => visit(p.id, 0, null));

    for (const p of pools) {
        if (!seen.has(p.id)) {
            if (mode === 'breadth') breadth([p]);
            else visit(p.id, 0, null);
        }
    }

    // Collapse recursive call groups (Tarjan SCC), then compute longest path through the DAG.
    const indices = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const active = new Set<string>();
    const components: string[][] = [];
    const componentOf = new Map<string, number>();
    let next = 0;
    const connect = (id: string): void => {
        indices.set(id, next);
        low.set(id, next++);
        stack.push(id);
        active.add(id);
        for (const child of children.get(id) || []) {
            if (!byId.has(child)) continue;
            if (!indices.has(child)) {
                connect(child);
                low.set(id, Math.min(low.get(id)!, low.get(child)!));
            } else if (active.has(child)) {
                low.set(id, Math.min(low.get(id)!, indices.get(child)!));
            }
        }
        if (low.get(id) === indices.get(id)) {
            const group: string[] = [];
            let member: string;
            do {
                member = stack.pop()!;
                active.delete(member);
                componentOf.set(member, components.length);
                group.push(member);
            } while (member !== id);
            components.push(group);
        }
    };

    for (const p of result) if (!indices.has(p.id)) connect(p.id);
    const links = components.map(() => new Set<number>());
    const incoming = components.map(() => 0);
    const depths = components.map(() => 0);
    const parents: (string | null)[] = components.map(() => null);

    for (const p of result) {
        for (const child of children.get(p.id) || []) {
            const a = componentOf.get(p.id)!;
            const b = componentOf.get(child);
            if (b !== undefined && a !== b && !links[a].has(b)) {
                links[a].add(b);
                incoming[b]++;
            }
        }
    }

    const queue = components.map((_, i) => i).filter(i => incoming[i] === 0);
    for (let i = 0; i < queue.length; i++) {
        const a = queue[i];
        for (const b of links[a]) {
            if (depths[b] < depths[a] + 1) {
                depths[b] = depths[a] + 1;
                parents[b] = result.find(
                    p => componentOf.get(p.id) === a && (children.get(p.id) || []).some(id => componentOf.get(id) === b)
                )?.id ?? null;
            }
            if (--incoming[b] === 0) queue.push(b);
        }
    }

    for (const p of result) {
        const group = componentOf.get(p.id)!;
        p.depth = depths[group];
        p.parentId = parents[group];
    }
    if (mode === 'breadth') result.sort((a, b) => a.depth - b.depth);
    return result;
}

function placeHierarchyLevels(
    items: any[],
    direction: string,
    gap: number,
    alignment: string = 'center',
    verticalGap: number = gap,
    packing: string = 'rows',
    layoutWidth: number = 0,
    maxProcessesPerRow: number = 0
): Map<string, { x: number; y: number }> {
    const levels: any[][] = [];
    for (const item of items) (levels[item.depth || 0] ??= []).push(item);
    const result = new Map<string, { x: number; y: number }>();

    if (direction === 'horizontal') {
        let x = 320;
        const commonAbove = Math.max(...items.map(p => p.above));
        for (const level of levels) {
            if (!level) continue;
            const left = Math.max(...level.map(p => p.left));
            const above = commonAbove;
            let y = 100 + above;
            for (let i = 0; i < level.length; i++) {
                const p = level[i];
                result.set(p.id, { x: x + left, y });
                y += p.below + verticalGap + (level[i + 1]?.above || 0);
            }
            x += left + Math.max(...level.map(p => p.right)) + gap;
        }
        return result;
    }

    if (packing === 'tiles' || packing === 'wrap') {
        const area = items.reduce((sum, p) => sum + (p.left + p.right + gap) * (p.above + p.below + verticalGap), 0);
        const maxWidth = Math.max(...items.map(p => p.left + p.right));
        const target = Math.max(maxWidth, Math.sqrt(area) * 1.5);
        const sorted = items.map((p, index) => ({ p, index })).sort(
            (a, b) => (a.p.depth || 0) - (b.p.depth || 0) || (b.p.above + b.p.below) - (a.p.above + a.p.below) || a.index - b.index
        );
        const factor = layoutWidthFactor(layoutWidth);
        const limit = Math.max(maxWidth, target * factor);

        const alignGroups = (groups: any[][], areaWidth: number): void => {
            const bounds = groups.map(group => {
                const left = Math.min(...group.map(p => result.get(p.id)!.x));
                const right = Math.max(...group.map(p => result.get(p.id)!.x + p.processWidth));
                return {
                    group,
                    left,
                    span: right - left,
                    leftReserve: left - Math.min(...group.map(p => result.get(p.id)!.x - p.left)),
                    rightReserve: Math.max(...group.map(p => result.get(p.id)!.x + p.right)) - right
                };
            });
            const leftReserve = Math.max(...bounds.map(b => b.leftReserve));
            const rightReserve = Math.max(...bounds.map(b => b.rightReserve));
            const span = Math.max(areaWidth - leftReserve - rightReserve, ...bounds.map(b => b.span));
            for (const b of bounds) {
                const slack = span - b.span;
                const shift = 320 + leftReserve + (alignment === 'right' ? slack : alignment === 'center' ? slack / 2 : 0) - b.left;
                for (const p of b.group) result.get(p.id)!.x += shift;
            }
        };

        if (packing === 'wrap') {
            const rowLimit = [1, 2, 3, 4].includes(Number(maxProcessesPerRow)) ? Number(maxProcessesPerRow) : Infinity;
            const remaining = [...sorted];
            const rows: any[][] = [];
            let y = 100;
            while (remaining.length) {
                const row: any[] = [];
                let used = 0;
                for (let i = 0; i < remaining.length && row.length < rowLimit;) {
                    const item = remaining[i];
                    const width = item.p.left + item.p.right;
                    if (used + (row.length ? gap : 0) + width <= limit + 0.001) {
                        row.push(item.p);
                        used += (row.length > 1 ? gap : 0) + width;
                        remaining.splice(i, 1);
                    } else {
                        i++;
                    }
                }
                // Guarantee forward progress if a single process exceeds the limit.
                if (!row.length && remaining.length) {
                    row.push(remaining.shift()!.p);
                }
                rows.push(row);
                const above = Math.max(...row.map(p => p.above));
                let x = 320;
                for (const p of row) {
                    result.set(p.id, { x: x + p.left, y: y + above });
                    x += p.left + p.right + gap;
                }
                y += above + Math.max(...row.map(p => p.below)) + verticalGap;
            }
            alignGroups(rows, limit);
            return result;
        }

        const layouts: { boxes: any[]; area: number; width: number; limit: number }[] = [];
        for (const candLimit of new Set([
            Math.max(maxWidth, target * factor * 0.85),
            Math.max(maxWidth, target * factor),
            Math.max(maxWidth, target * factor * 1.15)
        ])) {
            const boxes: any[] = [];
            let usedWidth = 0;
            let usedHeight = 0;
            for (const { p } of sorted) {
                const width = p.left + p.right;
                const height = p.above + p.below;
                const peers = boxes.filter(b => (b.p.depth || 0) === (p.depth || 0));
                const xs = [0, ...boxes.map(b => b.x + b.width + gap)];
                const ys = [0, ...boxes.map(b => b.y + b.height + verticalGap)];
                let best: any;
                for (const y of ys) {
                    for (const x of xs) {
                        if (x + width > candLimit + 0.001) continue;
                        if (boxes.some(b => x < b.x + b.width + gap && b.x < x + width + gap && y < b.y + b.height + verticalGap && b.y < y + height + verticalGap)) continue;
                        const proximity = peers.length
                            ? Math.min(...peers.map(b => Math.max(0, x - b.x - b.width, b.x - x - width) + Math.max(0, y - b.y - b.height, b.y - y - height)))
                            : 0;
                        const score = candLimit * Math.max(usedHeight, y + height) + 0.03 * candLimit * proximity;
                        const candidate = { p, x, y, width, height, score };
                        if (!best || score < best.score || (score === best.score && (y < best.y || (y === best.y && x < best.x)))) best = candidate;
                    }
                }
                if (!best) throw new Error('Could not pack process footprints.');
                boxes.push(best);
                usedWidth = Math.max(usedWidth, best.x + width);
                usedHeight = Math.max(usedHeight, best.y + height);
            }
            layouts.push({ boxes, area: usedWidth * usedHeight, width: usedWidth, limit: candLimit });
        }
        layouts.sort((a, b) => a.area - b.area || a.width - b.width);
        for (const b of layouts[0].boxes) result.set(b.p.id, { x: 320 + b.x + b.p.left, y: 100 + b.y + b.p.above });

        const packed = [...layouts[0].boxes].sort((a, b) => a.x - b.x || a.y - b.y);
        const overlapsY = (a: any, b: any): boolean =>
            a.y < b.y + b.height + verticalGap - 0.001 && b.y < a.y + a.height + verticalGap - 0.001;
        const leftPositions = new Map<string, number>();
        const rightPositions = new Map<string, number>();
        for (let i = 0; i < packed.length; i++) {
            const b = packed[i];
            let x = 0;
            for (let j = 0; j < i; j++) {
                const a = packed[j];
                if (overlapsY(a, b)) x = Math.max(x, leftPositions.get(a.p.id)! + a.p.right + gap + b.p.left);
            }
            leftPositions.set(b.p.id, x);
        }
        const leftReserve = Math.max(...items.map(p => p.left));
        const rightReserve = Math.max(...items.map(p => p.right - p.processWidth));
        const span = Math.max(layouts[0].limit - leftReserve - rightReserve, ...items.map(p => leftPositions.get(p.id)! + p.processWidth));
        for (let i = packed.length - 1; i >= 0; i--) {
            const b = packed[i];
            let x = span - b.p.processWidth;
            for (let j = i + 1; j < packed.length; j++) {
                const a = packed[j];
                if (overlapsY(a, b)) x = Math.min(x, rightPositions.get(a.p.id)! - a.p.left - gap - b.p.right);
            }
            rightPositions.set(b.p.id, x);
        }
        for (const p of items) {
            const left = leftPositions.get(p.id)!;
            const right = rightPositions.get(p.id)!;
            result.get(p.id)!.x = 320 + leftReserve + (alignment === 'right' ? right : alignment === 'center' ? (left + right) / 2 : left);
        }
        return result;
    }

    const widths = levels.map(level => level ? level.reduce((sum, p) => sum + p.left + p.right, 0) + gap * (level.length - 1) : 0);
    const widest = Math.max(...widths);
    const centers = new Map<string, number>();

    if (alignment !== 'center') {
        const validLevels = levels.filter(Boolean);
        const containerWidths = validLevels.map(level => {
            const w = level.reduce((sum, p) => sum + p.left + p.right, 0) + gap * (level.length - 1);
            return w - level[0].left - (level[level.length - 1].right - level[level.length - 1].processWidth);
        });
        const containerSpan = Math.max(...containerWidths);
        const leftEdge = 320 + Math.max(...validLevels.map(level => level[0].left));
        let y = 100;
        for (let depth = 0; depth < validLevels.length; depth++) {
            const level = validLevels[depth];
            let x = leftEdge + (alignment === 'right' ? containerSpan - containerWidths[depth] : 0) - level[0].left;
            const above = Math.max(...level.map(p => p.above));
            for (const p of level) {
                result.set(p.id, { x: x + p.left, y: y + above });
                x += p.left + p.right + gap;
            }
            y += above + Math.max(...level.map(p => p.below)) + verticalGap;
        }
        return result;
    }

    for (let depth = levels.length - 1; depth >= 0; depth--) {
        const level = levels[depth];
        if (!level) continue;
        let cursor = 320 + (widest - widths[depth]) / 2;
        const wanted = level.map(p => {
            const kids = items.filter(c => c.parentId === p.id && centers.has(c.id));
            const desired = kids.length
                ? (Math.min(...kids.map(c => centers.get(c.id)!)) + Math.max(...kids.map(c => centers.get(c.id)!))) / 2 - p.processWidth / 2
                : cursor + p.left;
            cursor += p.left + p.right + gap;
            return desired;
        });
        const positions: number[] = [];
        let edge = 0;
        level.forEach(p => {
            const x = edge + p.left;
            positions.push(x);
            edge = x + p.right + gap;
        });
        const shift = positions.reduce((sum, x, i) => sum + wanted[i] - x, 0) / positions.length;
        level.forEach((p, i) => {
            const x = positions[i] + shift;
            result.set(p.id, { x, y: 0 });
            centers.set(p.id, x + p.processWidth / 2);
        });
    }

    const min = Math.min(...items.map(p => result.get(p.id)!.x - p.left));
    const dx = 320 - min;
    let y = 100;
    for (const level of levels) {
        if (!level) continue;
        const above = Math.max(...level.map(p => p.above));
        for (const p of level) {
            const at = result.get(p.id)!;
            at.x += dx;
            at.y = y + above;
        }
        y += above + Math.max(...level.map(p => p.below)) + verticalGap;
    }
    return result;
}

function groupReceivers(pools: any[], messages: [string, any][], model: any): { byPool: Map<string, [string, any][]>; groups: Map<string, [string, any][]> } {
    const owner = new Map<string, string>();
    for (const p of pools) {
        owner.set(p.id, p.id);
        for (const id of p.moveIds) owner.set(id, p.id);
    }
    const groups = new Map<string, [string, any][]>();
    for (const entry of messages) {
        const link = entry[1];
        if (!owner.has(link.sourceSymbol) || owner.has(link.targetSymbol)) continue;
        if (!groups.has(link.targetSymbol)) groups.set(link.targetSymbol, []);
        groups.get(link.targetSymbol)!.push(entry);
    }
    const byPool = new Map<string, [string, any][]>(pools.map(p => [p.id, []]));
    for (const links of groups.values()) {
        const counts = new Map<string, number>();
        for (const [, l] of links) {
            const id = owner.get(l.sourceSymbol)!;
            counts.set(id, (counts.get(id) || 0) + 1);
        }
        const pool = pools.reduce((best, p) => ((counts.get(p.id) || 0) > (counts.get(best.id) || 0) ? p : best));
        const local = links.filter(([, l]) => owner.get(l.sourceSymbol) === pool.id);
        const distance = (entry: [string, any]): number => {
            const a = model[entry[1].sourceSymbol];
            return local.reduce((sum, [, l]) => {
                const b = model[l.sourceSymbol];
                return sum + Math.abs(a.x + a.width / 2 - b.x - b.width / 2) + Math.abs(a.y + a.height / 2 - b.y - b.height / 2);
            }, 0);
        };
        const representative = [...local].sort((a, b) => distance(a) - distance(b))[0];
        byPool.get(pool.id)!.push(representative);
    }
    return { byPool, groups };
}

interface ReceiverPosition { x: number; y: number; side?: string }

function placeTopReceivers(receivers: [string, any][], model: any, cfg: LayoutSettings): Map<string, ReceiverPosition> {
    const rows: number[][] = [];
    const positions = new Map<string, ReceiverPosition>();
    const ordered = [...receivers].sort((a, b) => model[a[1].sourceSymbol].x - model[b[1].sourceSymbol].x || a[0].localeCompare(b[0]));
    for (const [id, link] of ordered) {
        const step = model[link.sourceSymbol];
        const x = step.x + step.width / 2 - cfg.receiverWidth / 2;
        let row = 0;
        while (rows[row]?.some(left => x < left + cfg.receiverWidth + cfg.receiverStackGap && left < x + cfg.receiverWidth + cfg.receiverStackGap)) {
            row++;
        }
        (rows[row] ??= []).push(x);
        positions.set(id, { x, y: -cfg.receiverGap - cfg.receiverHeight - row * (cfg.receiverHeight + cfg.receiverStackGap) });
    }
    return positions;
}

function placeNearestReceivers(receivers: [string, any][], model: any, pool: any, cfg: LayoutSettings, obstacles: any[] = []): Map<string, any> {
    const positions = new Map<string, any>();
    const occupied = [...obstacles];
    const w = cfg.receiverWidth;
    const h = cfg.receiverHeight;
    const gap = cfg.receiverGap;
    for (const [id, link] of receivers) {
        const a = model[link.sourceSymbol];
        const cx = a.x + a.width / 2;
        const cy = a.y + a.height / 2;
        const side = ([
            ['above', a.y],
            ['bottom', pool.height - a.y - a.height],
            ['left', a.x],
            ['right', pool.width - a.x - a.width]
        ] as [string, number][]).sort((x, y) => x[1] - y[1])[0][0];
        const b = {
            side,
            x: side === 'left' ? -gap - w : side === 'right' ? pool.width + gap : cx - w / 2,
            y: side === 'above' ? -gap - h : side === 'bottom' ? pool.height + gap : cy - h / 2,
            width: w,
            height: h
        };
        while (occupied.some(o => b.x < o.x + o.width + cfg.receiverStackGap && o.x < b.x + w + cfg.receiverStackGap && b.y < o.y + o.height + cfg.receiverStackGap && o.y < b.y + h + cfg.receiverStackGap)) {
            if (side === 'above' || side === 'bottom') b.y += (side === 'above' ? -1 : 1) * (h + cfg.receiverStackGap);
            else b.x += (side === 'left' ? -1 : 1) * (w + cfg.receiverStackGap);
        }
        positions.set(id, b);
        occupied.push(b);
    }
    return positions;
}

function receiverConnector(a: any, b: any, side: string): number[][] {
    if (side === 'above') return [[a.x + a.width / 2, a.y], [b.x + b.width / 2, b.y + b.height]];
    if (side === 'bottom') return [[a.x + a.width / 2, a.y + a.height], [b.x + b.width / 2, b.y]];
    if (side === 'left') return [[a.x, a.y + a.height / 2], [b.x + b.width, b.y + b.height / 2]];
    return [[a.x + a.width, a.y + a.height / 2], [b.x, b.y + b.height / 2]];
}

function fitExceptionAtBorder(
    pool: any,
    child: any,
    obstacles: any[],
    segments: number[][][],
    pad: number,
    gap: number,
    extraSegments: (size: { width: number; height: number }) => number[][][] = () => []
): { x: number; y: number; width: number; height: number; area: number } {
    const w = child.width;
    const h = child.height;
    const top = 30 + pad;
    const xs = new Set<number>([pad, Math.max(pad, pool.width - pad - w)]);
    const ys = new Set<number>([top, Math.max(top, pool.height - pad - h)]);
    for (const o of obstacles) {
        xs.add(o.x + o.width + gap);
        xs.add(o.x - w - gap);
        ys.add(o.y + o.height + gap);
        ys.add(o.y - h - gap);
    }
    for (const [a, b] of segments) {
        xs.add(Math.max(a[0], b[0]) + gap);
        xs.add(Math.min(a[0], b[0]) - w - gap);
        ys.add(Math.max(a[1], b[1]) + gap);
        ys.add(Math.min(a[1], b[1]) - h - gap);
    }
    const intersects = (r: any, [a, b]: number[][]): boolean => {
        let low = 0, high = 1;
        const dx = b[0] - a[0], dy = b[1] - a[1];
        for (const [p, q] of [[-dx, a[0] - r.x], [dx, r.x + r.width - a[0]], [-dy, a[1] - r.y], [dy, r.y + r.height - a[1]]]) {
            if (!p) {
                if (q < 0) return false;
            } else {
                const t = q / p;
                if (p < 0) low = Math.max(low, t);
                else high = Math.min(high, t);
                if (low > high) return false;
            }
        }
        return true;
    };
    const candidates: { x: number; y: number; width: number; height: number; area: number }[] = [];
    const offer = (x: number, y: number): void => {
        if (x < pad || y < top) return;
        const width = Math.max(pool.width, x + w + pad);
        const height = Math.max(pool.height, y + h + pad);
        if (x !== pad && y !== top && Math.abs(x + w + pad - width) > 0.01 && Math.abs(y + h + pad - height) > 0.01) return;
        const r = { x: x - gap, y: y - gap, width: w + 2 * gap, height: h + 2 * gap };
        if (obstacles.some(o => r.x < o.x + o.width && o.x < r.x + r.width && r.y < o.y + o.height && o.y < r.y + r.height)) return;
        const lineRect = { x: x - gap + 0.1, y: y - gap + 0.1, width: w + 2 * gap - 0.2, height: h + 2 * gap - 0.2 };
        if ([...segments, ...extraSegments({ width, height })].some(line => intersects(lineRect, line))) return;
        candidates.push({ x, y, width, height, area: width * height });
    };
    for (const x of xs) {
        offer(x, top);
        offer(x, Math.max(top, pool.height - pad - h));
    }
    for (const y of ys) {
        offer(pad, y);
        offer(Math.max(pad, pool.width - pad - w), y);
    }
    const bottomDistance = (c: any): number => Math.max(0, c.height - pad - c.y - h);
    candidates.sort((a, b) => a.area - b.area || bottomDistance(a) - bottomDistance(b) || a.height - b.height || a.width - b.width || b.y - a.y || a.x - b.x);
    if (!candidates.length) throw new Error('No clear border space for exception subprocess. Layout was not applied.');
    return candidates[0];
}

export interface LayoutPlanReport {
    settings: LayoutSettings;
    snakeProcesses: any[];
    hierarchy: { id: string; name: string; depth: number; x: number }[];
    processes: number;
    steps: number;
    namedBranches: number;
    height: number;
    warnings: string[];
}

export interface LayoutPlanResult {
    after: any;
    report: LayoutPlanReport;
    labels: Record<string, boolean>;
}

/**
 * Deterministic iFlow layout planner. Takes the parsed model (`before`), returns a
 * re-positioned copy (`after`) plus a report. Throws when the diagram cannot be laid out
 * safely (for example a loop that needs a routing rule); callers must treat a throw as
 * "leave the diagram unchanged".
 */
export function plan(before: any, rawCfg: Partial<Record<keyof LayoutSettings, unknown>> = {}, lookup: Record<string, any> = {}, referenceContents: any = null): LayoutPlanResult {
    const cfg: LayoutSettings = {
        ...normalizeSettings(rawCfg),
        hierarchy: true,
        traversalOrder: 'breadth',
        indentHierarchy: false
    };
    const after = clone(before);
    const m = after.contents;
    const old = before.contents;
    const referenceGeometry = referenceContents || old;

    const pools = Object.entries(m).filter(([, p]: [string, any]) => p.symbols && m[p.object]?.customData?.type === 'Pool') as [string, any][];
    if (!pools.length) {
        return {
            after,
            report: {
                settings: cfg,
                snakeProcesses: [],
                hierarchy: [],
                processes: 0,
                steps: 0,
                namedBranches: 0,
                height: 0,
                warnings: ['No Integration Process or Local Integration Process pools found; layout left unchanged.']
            },
            labels: {}
        };
    }

    const exceptions = Object.entries(m).filter(([, p]: [string, any]) => p.symbols && m[p.object]?.customData?.flavor === 'ErrorEventSubProcessTemplate') as [string, any][];
    const exceptionIds = new Set(exceptions.map(([id]) => id));
    const containers: [string, any][] = [];
    const seenContainers = new Set<string>();

    const visitContainer = (pair: [string, any]): void => {
        const [id, p] = pair;
        if (seenContainers.has(id)) return;
        seenContainers.add(id);
        for (const cid of Object.keys(p.symbols)) {
            if (exceptionIds.has(cid)) visitContainer([cid, m[cid]]);
        }
        containers.push(pair);
    };
    pools.forEach(visitContainer);

    const containerPlans = new Map<string, any>();
    const seq = Object.entries(m).filter(([id, l]) => isFlowType(m, id, l, 'SequenceFlow')) as [string, any][];
    const msg = Object.entries(m).filter(([id, l]) => isFlowType(m, id, l, 'MessageFlow')) as [string, any][];
    const labels: Record<string, boolean> = {};
    const poolPlans: any[] = [];
    const warnings: string[] = [];
    const snakeEdges = new Set<string>();
    const snakeProcesses: any[] = [];

    const arrangedIds = new Set(containers.flatMap(([, p]) => Object.keys(p.symbols)));
    const activityIds: string[] = [];
    let commonWidth = cfg.minWidth;
    let limitedNames = 0;
    const activityHeight = Math.max(cfg.stepHeight, cfg.maxLines === 3 ? 64 : 60);

    for (const [id, s] of Object.entries(m).filter(([sid, sym]: [string, any]) => arrangedIds.has(sid) && sym.classDefinition === 'sap.bpm.modelling.ui.ActivitySymbol') as [string, any][]) {
        const name = String(m[s.object]?.name ?? '');
        let w = cfg.minWidth;
        const fits = (width: number): boolean => {
            const t = wordWrapText(name, width - 16, 12 * cfg.maxLines);
            return !t.isLinesClipped && t.lines.length <= cfg.maxLines && t.totalWidth <= width - 16;
        };
        if (cfg.fitText) {
            while (w < cfg.maxWidth && !fits(w)) w = Math.min(cfg.maxWidth, w + 10);
            if (!fits(w)) limitedNames++;
        }
        s.width = w;
        s.height = activityHeight;
        activityIds.push(id);
        commonWidth = Math.max(commonWidth, w);
    }
    if (cfg.uniformWidth) for (const id of activityIds) m[id].width = commonWidth;
    if (limitedNames) {
        warnings.push(`${limitedNames} step name(s) shortened with an ellipsis to keep the selected line limit. Increase Maximum width to show the full names.`);
    }

    for (const [pid, p] of containers) {
        const ids = Object.keys(p.symbols).filter(id => isShape(id, m[id]) && !exceptionIds.has(id));
        const set = new Set(ids);
        const edges = seq.filter(([, l]) => set.has(l.sourceSymbol) && set.has(l.targetSymbol));
        const indegree = new Map<string, number>(ids.map(id => [id, 0]));
        const out = new Map<string, [string, any][]>(ids.map(id => [id, []]));
        const incoming = new Map<string, [string, any][]>(ids.map(id => [id, []]));

        for (const pair of edges) {
            const [, l] = pair;
            indegree.set(l.targetSymbol, indegree.get(l.targetSymbol)! + 1);
            out.get(l.sourceSymbol)!.push(pair);
            incoming.get(l.targetSymbol)!.push(pair);
        }

        const ref = (id: string): any => referenceGeometry[id] || old[id];
        for (const [, arr] of out) {
            arr.sort((a, b) => {
                const ae = isEndEvent(a[1].targetSymbol, m);
                const be = isEndEvent(b[1].targetSymbol, m);
                return Number(ae) - Number(be) || ref(a[1].targetSymbol).y - ref(b[1].targetSymbol).y || a[0].localeCompare(b[0]);
            });
        }

        const order: string[] = [];
        const queue = ids.filter(id => indegree.get(id) === 0).sort((a, b) => old[a].y - old[b].y);
        while (queue.length) {
            const id = queue.shift()!;
            order.push(id);
            for (const [, l] of out.get(id)!) {
                indegree.set(l.targetSymbol, indegree.get(l.targetSymbol)! - 1);
                if (indegree.get(l.targetSymbol) === 0) queue.push(l.targetSymbol);
            }
        }
        if (order.length !== ids.length) {
            throw new Error('A loop in ' + (m[p.object]?.name || pid) + ' needs a separate routing rule. Layout was not changed.');
        }

        const pitch = activityHeight + cfg.branchGap;
        const edgeGap = ([, l]: [string, any]): number => {
            const name = m[l.object]?.name || '';
            return Math.max(cfg.stepGap, name ? Math.ceil(measureTextWidth(name)) + cfg.labelPadding + 30 : 0);
        };

        const branchStartGaps = new Map<string, number>();
        for (const [source, branches] of out) {
            if (!isGateway(source, m)) continue;
            const starts = branches.filter(([, l]) => !isEndEvent(l.targetSymbol, m) && incoming.get(l.targetSymbol)!.length === 1);
            if (starts.length > 1) {
                const gap = Math.max(...starts.map(edgeGap));
                for (const [eid] of starts) branchStartGaps.set(eid, gap);
            }
        }

        const rows = new Map<string, number>();
        let nextRow = 0;
        const visitRow = (id: string, row: number): void => {
            if (rows.has(id)) return;
            rows.set(id, row);
            nextRow = Math.max(nextRow, row + 1);
            const branches = out.get(id)!;
            branches.forEach(([, l], index) => {
                if (rows.has(l.targetSymbol)) return;
                visitRow(l.targetSymbol, index === 0 ? row : nextRow++);
            });
        };
        for (const id of order) if (!incoming.get(id)!.length && !rows.has(id)) visitRow(id, nextRow++);

        for (const id of order) {
            const n = m[id];
            const ins = incoming.get(id)!;
            let center = 80 + rows.get(id)! * pitch;
            if (isEndEvent(id, m)) {
                const plain = ins.filter(([, l]) => !isGateway(l.sourceSymbol, m));
                if (plain.length) {
                    center = Math.min(...plain.map(([, l]) => m[l.sourceSymbol].y + m[l.sourceSymbol].height / 2));
                } else if (ins.length === 1) {
                    const a = m[ins[0][1].sourceSymbol];
                    const branch = out.get(ins[0][1].sourceSymbol)!.findIndex(([eid]) => eid === ins[0][0]);
                    if (branch > 0) center = Math.max(a.y + a.height + 35, center - pitch / 2);
                }
            }
            n.y = center - n.height / 2;
            n.x = ins.length
                ? Math.max(...ins.map(([eid, l]) => {
                    const a = m[l.sourceSymbol];
                    return a.x + a.width + (branchStartGaps.get(eid) ?? edgeGap([eid, l]));
                }))
                : 36;
        }

        const bands = new Map<number, any>();
        const bandOf = new Map<string, any>();
        for (const id of ids) {
            const n = m[id];
            const key = n.y + n.height / 2;
            if (!bands.has(key)) bands.set(key, { original: key, ids: [], spans: [], height: 0, center: 80 });
            const band = bands.get(key);
            band.ids.push(id);
            band.height = Math.max(band.height, n.height);
            band.spans.push([n.x, n.x + n.width]);
            bandOf.set(id, band);
        }

        for (const [eid, l] of edges) {
            const a = m[l.sourceSymbol];
            const b = m[l.targetSymbol];
            const source = bandOf.get(l.sourceSymbol);
            const target = bandOf.get(l.targetSymbol);
            const secondary = isGateway(l.sourceSymbol, m) && out.get(l.sourceSymbol)!.findIndex(([id]) => id === eid) > 0;
            (secondary ? target : source).spans.push([secondary ? a.x + a.width / 2 : a.x + a.width, b.x]);
        }

        const packed: any[] = [];
        for (const band of [...bands.values()].sort((a, b) => a.original - b.original)) {
            let center = 80;
            for (const [eid, l] of edges) {
                if (bandOf.get(l.targetSymbol) !== band || !isGateway(l.sourceSymbol, m) || out.get(l.sourceSymbol)!.findIndex(([id]) => id === eid) < 1) continue;
                const parentBand = bandOf.get(l.sourceSymbol);
                if (parentBand !== band && packed.includes(parentBand)) {
                    center = Math.max(center, m[l.sourceSymbol].y + m[l.sourceSymbol].height + cfg.branchGap + band.height / 2);
                }
            }
            for (const earlier of packed) {
                const intersect = band.spans.some(([a, b]: number[]) => earlier.spans.some(([c, d]: number[]) => a < d + 20 && c < b + 20));
                if (intersect) center = Math.max(center, earlier.center + earlier.height / 2 + cfg.branchGap + band.height / 2);
            }
            band.center = center;
            for (const id of band.ids) m[id].y = center - m[id].height / 2;
            packed.push(band);
        }

        for (const source of order) {
            if (!isGateway(source, m)) continue;
            for (const [eid, link] of out.get(source)!.slice(1)) {
                const chain: string[] = [];
                const chainSet = new Set<string>();
                let nextId: string | null = link.targetSymbol;
                let terminal = false;
                while (nextId && !chainSet.has(nextId) && incoming.get(nextId)!.length === 1) {
                    chain.push(nextId);
                    chainSet.add(nextId);
                    if (isEndEvent(nextId, m)) {
                        terminal = true;
                        break;
                    }
                    if (out.get(nextId)!.length !== 1) break;
                    nextId = out.get(nextId)![0][1].targetSymbol;
                }
                if (!terminal) continue;
                const router = m[source];
                const half = Math.max(...chain.map(id => m[id].height)) / 2;
                const left = router.x + router.width / 2;
                const right = Math.max(...chain.map(id => m[id].x + m[id].width));
                const oldCenter = Math.min(...chain.map(id => m[id].y + m[id].height / 2));
                let center = router.y + router.height + cfg.branchGap + half;
                const obstacles = ids.filter(id => !chainSet.has(id) && id !== source).map(id => m[id]).filter(n => left < n.x + n.width + 12 && right > n.x - 12);
                const runs = edges
                    .filter(([edge, l]) => edge !== eid && !chainSet.has(l.sourceSymbol))
                    .map(([edge, l]) => {
                        const a = m[l.sourceSymbol];
                        const b = m[l.targetSymbol];
                        const secondary = isGateway(l.sourceSymbol, m) && out.get(l.sourceSymbol)!.findIndex(([key]) => key === edge) > 0;
                        return { x: secondary ? a.x + a.width / 2 : a.x + a.width, right: b.x, y: secondary ? b.y + b.height / 2 : a.y + a.height / 2 };
                    })
                    .filter(r => left < r.right && right > r.x);
                for (let attempt = 0; attempt < ids.length + edges.length + 1; attempt++) {
                    let nextCenter = center;
                    for (const n of obstacles) {
                        if (center + half + cfg.branchGap > n.y && center - half - cfg.branchGap < n.y + n.height) {
                            nextCenter = Math.max(nextCenter, n.y + n.height + cfg.branchGap + half);
                        }
                    }
                    for (const r of runs) {
                        if (Math.abs(center - r.y) < half + 24) nextCenter = Math.max(nextCenter, r.y + half + 24);
                    }
                    if (nextCenter === center) break;
                    center = nextCenter;
                }
                if (center <= oldCenter) for (const id of chain) m[id].y = center - m[id].height / 2;
            }
        }

        for (const [eid, l] of edges) {
            const a = m[l.sourceSymbol];
            const b = m[l.targetSymbol];
            const cy = a.y + a.height / 2;
            const dy = b.y + b.height / 2;
            const secondary = isGateway(l.sourceSymbol, m) && out.get(l.sourceSymbol)!.findIndex(([id]) => id === eid) > 0;
            let ps: number[][];
            if (secondary) {
                const sx = a.x + a.width / 2;
                const sy = a.y + a.height;
                const sharedActivity = !isEndEvent(l.targetSymbol, m) && incoming.get(l.targetSymbol)!.length > 1;
                const lane = sharedActivity && dy > sy + 30 ? sy + 20 : (dy > sy + 12 ? dy : sy + Math.max(35, cfg.branchGap / 2));
                ps = Math.abs(lane - dy) < 1 ? [[sx, sy], [sx, dy], [b.x, dy]] : [[sx, sy], [sx, lane], [b.x - 20, lane], [b.x - 20, dy], [b.x, dy]];
            } else if (Math.abs(cy - dy) < 1) {
                ps = [[a.x + a.width, cy], [b.x, dy]];
            } else {
                const join = b.x - 20;
                ps = [[a.x + a.width, cy], [join, cy], [join, dy], [b.x, dy]];
            }
            l.points = points(ps);
            for (const key of ['middleLabelOffsetX', 'middleLabelOffsetY', 'middleContentOffsetX', 'middleContentOffsetY']) l[key] = 0;
            if (m[l.object]?.name) {
                labels[eid] = true;
                l.middleLabelWidth = Math.max(120, Math.ceil(measureTextWidth(m[l.object].name)) + 12);
                l.middleLabelHeight = 24;
            }
        }

        if (cfg.snake && !exceptionIds.has(pid)) {
            const steps = order.filter(
                id => m[id].classDefinition === 'sap.bpm.modelling.ui.ActivitySymbol' || (isGateway(id, m) && incoming.get(id)!.length === 1 && out.get(id)!.length === 1)
            );
            const simple =
                edges.length === ids.length - 1 &&
                order.every(id => incoming.get(id)!.length <= 1 && out.get(id)!.length <= 1) &&
                order.every(id => steps.includes(id) || isStartEvent(id, m) || isEndEvent(id, m));

            if (simple && cfg.snakeStraight !== false && steps.length > cfg.stepsPerRow) {
                const snakeRows: string[][] = [];
                for (let i = 0; i < steps.length; i += cfg.stepsPerRow) snakeRows.push(steps.slice(i, i + cfg.stepsPerRow));
                const gap = Math.max(cfg.stepGap, ...edges.map(edgeGap));
                const start = order.find(id => isStartEvent(id, m));
                const end = order.find(id => isEndEvent(id, m));
                const left = 36 + Math.max(start ? m[start].width : 0, end ? m[end].width : 0) + gap;
                const rowWidth = Math.max(...snakeRows.map(row => row.reduce((sum, id) => sum + m[id].width, 0) + (row.length - 1) * gap));
                const right = left + rowWidth;
                const rank = new Map<string, number>();
                const reverse = (r: number): boolean => cfg.snakeStyle !== 'return' && r % 2 === 1;

                snakeRows.forEach((row, r) => {
                    let x = reverse(r) ? right : left;
                    for (const id of row) {
                        const n = m[id];
                        n.x = reverse(r) ? x - n.width : x;
                        n.y = 80 + r * pitch - n.height / 2;
                        rank.set(id, r);
                        x = reverse(r) ? n.x - gap : n.x + n.width + gap;
                    }
                });
                if (start) {
                    m[start].x = left - gap - m[start].width;
                    m[start].y = 80 - m[start].height / 2;
                    rank.set(start, 0);
                }
                if (end) {
                    const last = m[steps[steps.length - 1]];
                    const r = snakeRows.length - 1;
                    m[end].x = reverse(r) ? last.x - gap - m[end].width : last.x + last.width + gap;
                    m[end].y = last.y + last.height / 2 - m[end].height / 2;
                    rank.set(end, r);
                }
                for (const [eid, l] of edges) {
                    const a = m[l.sourceSymbol];
                    const b = m[l.targetSymbol];
                    const r = rank.get(l.sourceSymbol)!;
                    const nextRank = rank.get(l.targetSymbol)!;
                    const cy = a.y + a.height / 2;
                    const dy = b.y + b.height / 2;
                    let ps: number[][];
                    if (r === nextRank) {
                        ps = reverse(r) ? [[a.x, cy], [b.x + b.width, dy]] : [[a.x + a.width, cy], [b.x, dy]];
                    } else if (cfg.snakeStyle === 'return') {
                        const laneY = (a.y + a.height + b.y) / 2;
                        ps = [[a.x + a.width, cy], [a.x + a.width + 24, cy], [a.x + a.width + 24, laneY], [left - 24, laneY], [left - 24, dy], [b.x, dy]];
                    } else {
                        const lane = r % 2 ? left - 24 : right + 24;
                        ps = r % 2 ? [[a.x, cy], [lane, cy], [lane, dy], [b.x, dy]] : [[a.x + a.width, cy], [lane, cy], [lane, dy], [b.x + b.width, dy]];
                    }
                    l.points = points(ps);
                    snakeEdges.add(eid);
                }
                snakeProcesses.push({ id: pid, steps: steps.length, rows: snakeRows.map(row => row.length) });
            } else if (!simple) {
                const used = new Set<string>();
                const chains: string[][] = [];
                const boundary = (id: string): boolean => incoming.get(id)!.length > 1 || out.get(id)!.length > 1;
                for (const id of order) {
                    if (!steps.includes(id) || used.has(id) || boundary(id)) continue;
                    const chain: string[] = [];
                    let current: string | null = id;
                    while (current && steps.includes(current) && !used.has(current) && !boundary(current)) {
                        chain.push(current);
                        used.add(current);
                        const currentLinks: [string, any][] = out.get(current)!;
                        const following: string | null = currentLinks.length === 1 ? currentLinks[0][1].targetSymbol : null;
                        current = following && incoming.get(following)!.length === 1 ? following : null;
                    }
                    const tail = out.get(chain[chain.length - 1]) || [];
                    const toEnd = tail.length === 1 && isEndEvent(tail[0][1].targetSymbol, m);
                    if (chain.length > cfg.stepsPerRow && (toEnd ? cfg.snakeToEnd !== false : cfg.snakeBetween !== false)) {
                        chains.push(chain);
                    }
                }
                chains.sort((a, b) => m[b[0]].y - m[a[0]].y || m[b[0]].x - m[a[0]].x);
                const internal = new Set<string>();
                const reversed = new Set<string>();
                const wrappedGroups: string[][] = [];
                for (const chain of chains) {
                    const snakeRows: string[][] = [];
                    for (let i = 0; i < chain.length; i += cfg.stepsPerRow) snakeRows.push(chain.slice(i, i + cfg.stepsPerRow));
                    const chainSet = new Set(chain);
                    const first = m[chain[0]];
                    const base = first.y + first.height / 2;
                    const left = first.x;
                    const links = edges.filter(([, l]) => chainSet.has(l.sourceSymbol) && chainSet.has(l.targetSymbol));
                    const gap = Math.max(cfg.stepGap, ...links.map(edgeGap));
                    const extra = (snakeRows.length - 1) * pitch;
                    const protectedIds = new Set(wrappedGroups.filter(g => m[g[0]].y + m[g[0]].height / 2 <= base + 1).flat());
                    for (const id of ids) {
                        if (!chainSet.has(id) && !protectedIds.has(id) && m[id].y + m[id].height / 2 > base + 1) m[id].y += extra;
                    }
                    const rowWidth = Math.max(...snakeRows.map(row => row.reduce((sum, id) => sum + m[id].width, 0) + (row.length - 1) * gap));
                    const right = left + rowWidth;
                    const rank = new Map<string, number>();
                    const reverse = (r: number): boolean => cfg.snakeStyle !== 'return' && r % 2 === 1;
                    snakeRows.forEach((row, r) => {
                        let x = reverse(r) ? right : left;
                        for (const id of row) {
                            const n = m[id];
                            n.x = reverse(r) ? x - n.width : x;
                            n.y = base + r * pitch - n.height / 2;
                            rank.set(id, r);
                            if (reverse(r)) reversed.add(id);
                            x = reverse(r) ? n.x - gap : n.x + n.width + gap;
                        }
                    });
                    for (const [eid, l] of links) {
                        const a = m[l.sourceSymbol];
                        const b = m[l.targetSymbol];
                        const r = rank.get(l.sourceSymbol)!;
                        const nextRank = rank.get(l.targetSymbol)!;
                        const cy = a.y + a.height / 2;
                        const dy = b.y + b.height / 2;
                        let ps: number[][];
                        if (r === nextRank) {
                            ps = reverse(r) ? [[a.x, cy], [b.x + b.width, dy]] : [[a.x + a.width, cy], [b.x, dy]];
                        } else if (cfg.snakeStyle === 'return') {
                            const laneY = (a.y + a.height + b.y) / 2;
                            ps = [[a.x + a.width, cy], [right + 24, cy], [right + 24, laneY], [left - 24, laneY], [left - 24, dy], [b.x, dy]];
                        } else {
                            const lane = r % 2 ? left - 24 : right + 24;
                            ps = r % 2 ? [[a.x, cy], [lane, cy], [lane, dy], [b.x, dy]] : [[a.x + a.width, cy], [lane, cy], [lane, dy], [b.x + b.width, dy]];
                        }
                        l.points = points(ps);
                        internal.add(eid);
                        snakeEdges.add(eid);
                    }
                    const wrappedGroup = [...chain];
                    const lastId = chain[chain.length - 1];
                    const last = m[lastId];
                    const tail = out.get(lastId)!;
                    if (tail.length === 1 && isEndEvent(tail[0][1].targetSymbol, m)) {
                        const endId = tail[0][1].targetSymbol;
                        const end = m[endId];
                        const ordinary = incoming.get(endId)!.filter(([, l]) => !isGateway(l.sourceSymbol, m));
                        const earliest = Math.min(...ordinary.map(([, l]) => m[l.sourceSymbol].y + m[l.sourceSymbol].height / 2));
                        if (Math.abs(earliest - last.y - last.height / 2) < 1) {
                            const shared = incoming.get(endId)!.length > 1;
                            const backwards = reversed.has(lastId) && !shared;
                            end.x = shared ? right + gap : backwards ? last.x - gap - end.width : last.x + last.width + gap;
                            end.y = earliest - end.height / 2;
                            if (backwards) reversed.add(endId);
                            wrappedGroup.push(endId);
                        }
                    }
                    wrappedGroups.push(wrappedGroup);
                    snakeProcesses.push({ id: pid, section: chain[0], steps: chain.length, rows: snakeRows.map(row => row.length) });
                }
                if (chains.length) {
                    const owner = new Map<string, any>();
                    const blocks: any[] = [];
                    const addBlock = (members: string[]): void => {
                        const blockLeft = Math.min(...members.map(id => m[id].x));
                        const blockRight = Math.max(...members.map(id => m[id].x + m[id].width));
                        const block = { members, left: blockLeft, width: blockRight - blockLeft, in: [] as any[], out: [] as any[], degree: 0, x: 0 };
                        blocks.push(block);
                        for (const id of members) owner.set(id, block);
                    };
                    for (const group of wrappedGroups) addBlock(group);
                    for (const id of ids) if (!owner.has(id)) addBlock([id]);
                    for (const pair of edges) {
                        const a = owner.get(pair[1].sourceSymbol);
                        const b = owner.get(pair[1].targetSymbol);
                        if (a === b) continue;
                        a.out.push(b);
                        b.in.push(pair);
                        b.degree++;
                    }
                    const ready = blocks.filter(b => !b.degree);
                    const done: any[] = [];
                    while (ready.length) {
                        const block = ready.shift()!;
                        done.push(block);
                        const bx = block.in.length
                            ? Math.max(...block.in.map((pair: [string, any]) => {
                                const previous = owner.get(pair[1].sourceSymbol);
                                return previous.x + previous.width + (branchStartGaps.get(pair[0]) ?? edgeGap(pair));
                            }))
                            : 36;
                        block.x = bx;
                        const dx = bx - block.left;
                        for (const id of block.members) m[id].x += dx;
                        for (const nextBlock of block.out) if (--nextBlock.degree === 0) ready.push(nextBlock);
                    }
                    if (done.length !== blocks.length) {
                        throw new Error('Unable to compact snake sections around a shared junction.');
                    }
                    for (const [eid, l] of edges) {
                        if (internal.has(eid)) continue;
                        const a = m[l.sourceSymbol];
                        const b = m[l.targetSymbol];
                        const cy = a.y + a.height / 2;
                        const dy = b.y + b.height / 2;
                        const secondary = isGateway(l.sourceSymbol, m) && out.get(l.sourceSymbol)!.findIndex(([key]) => key === eid) > 0;
                        const sx = reversed.has(l.sourceSymbol) ? a.x : a.x + a.width;
                        const tx = reversed.has(l.targetSymbol) ? b.x + b.width : b.x;
                        let ps: number[][];
                        if (secondary) {
                            const x = a.x + a.width / 2;
                            const y = a.y + a.height;
                            const lane = dy > y + 12 ? dy : y + Math.max(35, cfg.branchGap / 2);
                            ps = [[x, y], [x, lane], [tx - 20, lane], [tx - 20, dy], [tx, dy]];
                        } else if (reversed.has(l.sourceSymbol) && isEndEvent(l.targetSymbol, m) && incoming.get(l.targetSymbol)!.length > 1) {
                            const lane = a.y + a.height + Math.max(24, cfg.branchGap / 2);
                            ps = [[sx, cy], [sx - 24, cy], [sx - 24, lane], [tx - 20, lane], [tx - 20, dy], [tx, dy]];
                        } else if (Math.abs(cy - dy) < 1) {
                            ps = [[sx, cy], [tx, dy]];
                        } else if (sx <= tx && !reversed.has(l.sourceSymbol)) {
                            ps = [[sx, cy], [tx - 20, cy], [tx - 20, dy], [tx, dy]];
                        } else {
                            const lane = a.y + a.height + Math.max(24, cfg.branchGap / 2);
                            const exit = reversed.has(l.sourceSymbol) ? sx - 24 : sx + 24;
                            ps = [[sx, cy], [exit, cy], [exit, lane], [tx - 20, lane], [tx - 20, dy], [tx, dy]];
                        }
                        l.points = points(ps);
                        snakeEdges.add(eid);
                    }
                    for (const [eid, l] of edges) {
                        if (internal.has(eid)) {
                            const ps = parse(l.points);
                            const a = m[l.sourceSymbol];
                            const dy = a.y + a.height / 2 - ps[0][1];
                            const dx = (reversed.has(l.sourceSymbol) ? a.x : a.x + a.width) - ps[0][0];
                            if (dx || dy) l.points = points(ps.map(([x, y]) => [x + dx, y + dy]));
                        }
                    }
                }
            }
        }

        const maxX = Math.max(36, ...ids.map(id => m[id].x + m[id].width), ...edges.flatMap(([, l]) => parse(l.points).map(pt => pt[0])));
        const maxY = Math.max(60, ...ids.map(id => m[id].y + m[id].height + 22), ...edges.flatMap(([, l]) => parse(l.points).map(pt => pt[1] + 24)));
        p.x = 0;
        p.y = 0;
        p.width = maxX + 36;
        p.height = maxY;

        const cp: any = {
            id: pid,
            p,
            ids,
            edges,
            out,
            order,
            name: m[p.object]?.name || pid,
            process: m[p.object]?.process,
            main: m[p.object]?.customData?.flavor === 'Process',
            moveIds: [...ids],
            moveEdges: [...edges]
        };

        {
            const textBounds = ids
                .filter(id => m[id].classDefinition !== 'sap.bpm.modelling.ui.ActivitySymbol')
                .map(id => {
                    const n = m[id];
                    const textLines = String(m[n.object]?.name || '').split(/\r?\n/);
                    const width = Math.max(n.width, ...textLines.map(line => measureTextWidth(line) + 8));
                    return { left: n.x + n.width / 2 - width / 2, right: n.x + n.width / 2 + width / 2, bottom: n.y + n.height + textLines.length * 14 + 8 };
                });
            const pathPoints = edges.flatMap(([, l]) => parse(l.points));
            const pad = cfg.processPadding;
            const minX = Math.min(...ids.map(id => m[id].x), ...textBounds.map(b => b.left), ...pathPoints.map(pt => pt[0]));
            const minY = Math.min(...ids.map(id => m[id].y), ...pathPoints.map(pt => pt[1]));
            const dx = pad - (Number.isFinite(minX) ? minX : 0);
            const dy = 30 + pad - (Number.isFinite(minY) ? minY : 0);
            for (const id of ids) {
                m[id].x += dx;
                m[id].y += dy;
            }
            for (const [, l] of edges) l.points = points(parse(l.points).map(([x, y]) => [x + dx, y + dy]));
            const titleWidth = measureTextWidth(String(m[p.object]?.name || ''));
            p.width = Math.max(maxX, ...textBounds.map(b => b.right)) + dx + pad;
            p.width = Math.max(p.width, titleWidth + 2 * pad, exceptionIds.has(pid) ? cfg.exsubMinWidth : 0);
            p.height = Math.max(ids.length ? 0 : 80, ...ids.map(id => m[id].y + m[id].height), ...textBounds.map(b => b.bottom + dy), ...pathPoints.map(pt => pt[1] + dy)) + pad;

            for (const id of ids.filter(cid => exceptionIds.has(pid) && isEndEvent(cid, m))) {
                const n = m[id];
                const labelWidth = Math.max(n.width, ...String(m[n.object]?.name || '').split(/\r?\n/).map(line => measureTextWidth(line) + 8));
                const targetX = p.width - pad - labelWidth / 2 - n.width / 2;
                if (ids.some(other => other !== id && targetX < m[other].x + m[other].width && targetX + n.width > m[other].x && n.y < m[other].y + m[other].height && n.y + n.height > m[other].y)) {
                    continue;
                }
                n.x = targetX;
                for (const [, l] of edges.filter(([, link]) => link.targetSymbol === id)) {
                    const ps = parse(l.points);
                    ps[ps.length - 1] = [n.x, n.y + n.height / 2];
                    l.points = points(ps);
                }
            }
        }

        const nested = Object.keys(p.symbols).filter(id => exceptionIds.has(id));
        if (nested.length) {
            const margin = cfg.processPadding;
            p.width = Math.max(p.width, ...nested.map(id => m[id].width + 2 * margin));
            let bottom = p.height - margin;
            for (const id of nested) {
                const child = containerPlans.get(id);
                let x = cfg.exsubAlignment === 'left'
                    ? margin
                    : cfg.exsubAlignment === 'right'
                        ? p.width - child.p.width - margin
                        : (p.width - child.p.width) / 2;
                let y = bottom + cfg.branchGap;

                if (cfg.exsubAlignment === 'space') {
                    const obstacles = cp.ids.map((cid: string) => {
                        const n = m[cid];
                        const external = n.classDefinition !== 'sap.bpm.modelling.ui.ActivitySymbol' && !n.symbols;
                        const textLines = String(m[n.object]?.name || '').split(/\r?\n/);
                        const width = external ? Math.max(n.width, ...textLines.map(line => measureTextWidth(line) + 8)) : n.width;
                        return { x: n.x + n.width / 2 - width / 2, y: n.y, width, height: n.height + (external ? textLines.length * 14 + 8 : 0) };
                    });
                    const segments: number[][][] = cp.moveEdges.flatMap(([, l]: [string, any]) => {
                        const ps = parse(l.points);
                        return ps.slice(1).map((pt, i) => [ps[i], pt]);
                    });
                    for (const [, l] of cp.moveEdges) {
                        const name = m[l.object]?.name;
                        if (!name) continue;
                        const ps = parse(l.points);
                        const runs = ps.slice(1).map((b, i) => [ps[i], b]).filter(([a, b]) => Math.abs(a[1] - b[1]) < 1).sort((a, b) => Math.abs(b[1][0] - b[0][0]) - Math.abs(a[1][0] - a[0][0]));
                        if (runs.length) {
                            const [a, b] = runs[0];
                            const width = measureTextWidth(name) + 8;
                            obstacles.push({ x: (a[0] + b[0]) / 2 - width / 2, y: a[1] - 24, width, height: 24 });
                        }
                    }
                    const members = new Set<string>(cp.moveIds);
                    const calls = msg.filter(([, l]) => members.has(l.sourceSymbol) && !members.has(l.targetSymbol)).sort((a, b) => m[a[1].sourceSymbol].y - m[b[1].sourceSymbol].y || m[a[1].sourceSymbol].x - m[b[1].sourceSymbol].x);
                    const adapterSegments = (box: { width: number; height: number }): number[][][] => {
                        const positions: Map<string, any> = cfg.receiverPlacement === 'nearest'
                            ? placeNearestReceivers(calls, m, box, cfg)
                            : cfg.receiverPlacement === 'above'
                                ? placeTopReceivers(calls, m, cfg)
                                : new Map(calls.map(([eid], i) => [eid, { x: box.width + cfg.receiverGap, y: i * (cfg.receiverHeight + cfg.receiverStackGap), side: 'right' }]));
                        return calls.map(([eid, l]) => {
                            const at = positions.get(eid);
                            return receiverConnector(m[l.sourceSymbol], { ...at, width: cfg.receiverWidth, height: cfg.receiverHeight }, at.side || 'above');
                        }).concat(
                            msg.filter(([, l]) => members.has(l.targetSymbol) && !members.has(l.sourceSymbol)).map(([, l]) => {
                                const n = m[l.targetSymbol];
                                return [[-100, n.y + n.height / 2], [n.x, n.y + n.height / 2]];
                            })
                        );
                    };
                    const fit = fitExceptionAtBorder(p, child.p, obstacles, segments, margin, cfg.branchGap, adapterSegments);
                    x = fit.x;
                    y = fit.y;
                    p.width = fit.width;
                    p.height = fit.height;
                }

                child.p.x = x;
                child.p.y = y;
                for (const cid of child.moveIds) {
                    m[cid].x += x;
                    m[cid].y += y;
                }
                for (const [, l] of child.moveEdges) l.points = points(parse(l.points).map(([cx, cy]) => [cx + x, cy + y]));
                cp.ids.push(id);
                cp.moveIds.push(id, ...child.moveIds);
                cp.moveEdges.push(...child.moveEdges);
                bottom = y + child.p.height;
            }
            if (cfg.exsubAlignment !== 'space') p.height = bottom + margin;
        }

        containerPlans.set(pid, cp);
        if (!exceptionIds.has(pid)) poolPlans.push(cp);
    }

    let ordered = poolPlans;
    if (cfg.hierarchy) {
        const byProcess = new Map<string, any>(poolPlans.map(p => [p.process, p]));
        const children = new Map<string, string[]>();
        for (const p of poolPlans) {
            const called: string[] = [];
            const visited = new Set<string>();
            const walk = (id: string): void => {
                if (visited.has(id)) return;
                visited.add(id);
                const s = m[id];
                const obj = m[s?.object];
                const v = lookup[s?.object];
                if (['NonLoopingProcess', 'LoopingProcess'].includes(obj?.customData?.flavor)) {
                    const ref = v?.propertyStore?.[v.propertyIndex]?.allAttributes?.processId?.value;
                    if (byProcess.has(ref) && !called.includes(byProcess.get(ref).id)) called.push(byProcess.get(ref).id);
                }
                for (const [, l] of p.out.get(id) || []) walk(l.targetSymbol);
            };
            for (const id of p.moveIds) walk(id);
            children.set(p.id, called);
        }
        ordered = orderCallHierarchy(poolPlans, children, cfg.traversalOrder);
    }

    const receiverGroups = groupReceivers(ordered, msg, m);
    const receiverSides = new Map<string, string>();
    let y = 100;

    const footprints = ordered.map(p => {
        const poolMemberSet = new Set<string>([p.id, ...p.moveIds]);
        const receivers = receiverGroups.byPool.get(p.id)!.sort((a, b) => m[a[1].sourceSymbol].y - m[b[1].sourceSymbol].y || m[a[1].sourceSymbol].x - m[b[1].sourceSymbol].x);
        const senders = msg.filter(([, l]) => poolMemberSet.has(l.targetSymbol) && !poolMemberSet.has(l.sourceSymbol));
        const senderBoxes = senders.map(([, l]) => {
            const a = m[l.sourceSymbol];
            const b = m[l.targetSymbol];
            return { x: -100 - a.width, y: b.y + b.height / 2 - a.height / 2, width: a.width, height: a.height };
        });
        p.receiverPositions = cfg.receiverPlacement === 'nearest'
            ? placeNearestReceivers(receivers, m, p.p, cfg, senderBoxes)
            : cfg.receiverPlacement === 'above'
                ? placeTopReceivers(receivers, m, cfg)
                : new Map(receivers.map(([id], i) => [id, { x: p.p.width + cfg.receiverGap, y: i * (cfg.receiverHeight + cfg.receiverStackGap), side: 'right' }]));
        const receiverBoxes = [...p.receiverPositions.values()].map((at: any) => ({ ...at, width: cfg.receiverWidth, height: cfg.receiverHeight }));
        const boxes = [...senderBoxes, ...receiverBoxes];
        return {
            id: p.id,
            depth: p.depth || 0,
            parentId: p.parentId,
            processWidth: p.p.width,
            left: Math.max(0, ...boxes.map(b => -b.x)),
            right: Math.max(p.p.width, ...boxes.map(b => b.x + b.width)),
            above: Math.max(0, ...boxes.map(b => -b.y)),
            below: Math.max(p.p.height, ...boxes.map(b => b.y + b.height))
        };
    });

    const placements = placeHierarchyLevels(
        footprints,
        cfg.processDirection,
        cfg.processGapHorizontal,
        cfg.hierarchyAlignment,
        cfg.processGapVertical,
        cfg.levelPacking,
        cfg.layoutWidth,
        cfg.maxProcessesPerRow
    );

    for (const p of ordered) {
        const set = new Set<string>([p.id, ...p.moveIds]);
        const receivers = receiverGroups.byPool.get(p.id)!.sort((a, b) => m[a[1].sourceSymbol].y - m[b[1].sourceSymbol].y || m[a[1].sourceSymbol].x - m[b[1].sourceSymbol].x);
        const { x: px, y: py } = placements.get(p.id)!;
        p.p.x = px;
        p.p.y = py;
        for (const id of p.moveIds) {
            m[id].x += px;
            m[id].y += py;
        }
        for (const [, l] of p.moveEdges) l.points = points(parse(l.points).map(([x, yy]) => [x + px, yy + py]));
        for (const [id, l] of receivers) {
            const b = m[l.targetSymbol];
            b.width = cfg.receiverWidth;
            b.height = cfg.receiverHeight;
            const at = p.receiverPositions.get(id);
            b.x = px + at.x;
            b.y = py + at.y;
            receiverSides.set(l.targetSymbol, at.side || 'above');
            for (const k of ['middleLabelOffsetX', 'middleLabelOffsetY', 'middleContentOffsetX', 'middleContentOffsetY']) l[k] = 0;
        }
        for (const [, l] of msg.filter(([, link]) => set.has(link.targetSymbol) && !set.has(link.sourceSymbol))) {
            const a = m[l.sourceSymbol];
            const b = m[l.targetSymbol];
            a.x = px - 100 - a.width;
            a.y = b.y + b.height / 2 - a.height / 2;
            l.points = points([[a.x + a.width, a.y + a.height / 2], [b.x, b.y + b.height / 2]]);
        }
        const nextY = py + footprints.find(f => f.id === p.id)!.below + cfg.processGapVertical;
        y = Math.max(y, nextY);
    }

    for (const [target, links] of receiverGroups.groups) {
        for (const [, l] of links) {
            l.points = points(receiverConnector(m[l.sourceSymbol], m[target], receiverSides.get(target)!));
            for (const k of ['middleLabelOffsetX', 'middleLabelOffsetY', 'middleContentOffsetX', 'middleContentOffsetY']) l[k] = 0;
        }
    }

    for (const p of containerPlans.values()) {
        for (let i = 0; i < p.ids.length; i++) {
            for (let j = i + 1; j < p.ids.length; j++) {
                const a = m[p.ids[i]];
                const b = m[p.ids[j]];
                if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) {
                    throw new Error('Overlapping steps detected in ' + p.name + '. Layout was not applied.');
                }
            }
        }
    }

    for (const [, l] of seq) {
        if (!arrangedIds.has(l.sourceSymbol) || !arrangedIds.has(l.targetSymbol)) continue;
        const ps = parse(l.points);
        for (const [q, n] of [[ps[0], m[l.sourceSymbol]], [ps[ps.length - 1], m[l.targetSymbol]]] as [number[], any][]) {
            if (q[0] < n.x - 0.1 || q[0] > n.x + n.width + 0.1 || q[1] < n.y - 0.1 || q[1] > n.y + n.height + 0.1) {
                throw new Error('Disconnected sequence connector detected. Layout was not applied.');
            }
        }
    }

    for (const [id, v] of Object.entries(old) as [string, any][]) {
        if (!isShape(id, v) && !isEdge(id, v) && stable(v) !== stable(m[id])) {
            throw new Error('Business data changed unexpectedly. Layout was not applied.');
        }
    }

    for (const [id, l] of seq) {
        if (snakeEdges.has(id) || !arrangedIds.has(l.sourceSymbol) || !arrangedIds.has(l.targetSymbol)) continue;
        const ps = parse(l.points);
        if (ps.some((pt, i) => i && pt[0] < ps[i - 1][0] - 0.01)) {
            throw new Error('Backward connector detected. Layout was not applied.');
        }
    }

    for (const p of containerPlans.values()) {
        for (const [id, branches] of p.out as Map<string, [string, any][]>) {
            if (!isGateway(id, m) || branches.length < 2) continue;
            const a = m[id];
            branches.forEach(([, l], index) => {
                const ps = parse(l.points);
                if (index === 0) {
                    if (Math.abs(ps[0][0] - a.x - a.width) > 0.1) throw new Error('First router branch must exit right.');
                } else if (
                    Math.abs(ps[0][0] - a.x - a.width / 2) > 0.1 ||
                    Math.abs(ps[0][1] - a.y - a.height) > 0.1 ||
                    Math.abs(ps[1][0] - ps[0][0]) > 0.1 ||
                    ps[1][1] <= ps[0][1]
                ) {
                    throw new Error('Later router branches must exit straight down.');
                }
            });
        }
    }

    for (const [id, n] of Object.entries(m).filter(([cid]) => arrangedIds.has(cid) && isEndEvent(cid, m)) as [string, any][]) {
        const ordinary = seq.filter(([, l]) => l.targetSymbol === id && !isGateway(l.sourceSymbol, m));
        if (ordinary.length && Math.abs(n.y + n.height / 2 - Math.min(...ordinary.map(([, l]) => m[l.sourceSymbol].y + m[l.sourceSymbol].height / 2))) > 0.1) {
            throw new Error('End must align with its earliest non-router branch.');
        }
    }

    return {
        after,
        report: {
            settings: cfg,
            snakeProcesses,
            hierarchy: ordered.map(p => ({ id: p.id, name: p.name, depth: p.depth || 0, x: p.p.x })),
            processes: ordered.length,
            steps: activityIds.length,
            namedBranches: Object.keys(labels).length,
            height: Math.max(0, y - 100),
            warnings
        },
        labels
    };
}
