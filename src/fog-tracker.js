(function (root) {
  'use strict';

  /**
   * Ray-casting point-in-polygon check for flat [x0, y0, x1, y1, ...] arrays.
   */
  function isPointInFlatPolygon(px, py, points) {
    if (!Array.isArray(points) || points.length < 6) {
      return false;
    }
    let inside = false;
    const len = points.length;
    for (let i = 0, j = len - 2; i < len; j = i, i += 2) {
      const xi = points[i];
      const yi = points[i + 1];
      const xj = points[j];
      const yj = points[j + 1];

      const intersect =
        (yi > py) !== (yj > py) &&
        px < ((xj - xi) * (py - yi)) / (yj - yi || 1e-9) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function computePolygonBounds(points) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < points.length; i += 2) {
      const x = points[i];
      const y = points[i + 1];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    return { minX, minY, maxX, maxY };
  }

  /**
   * Tracks player token dwell time per grid space and marks visibility polygons
   * as "actually seen" only after a player spends >= minDwellMs on that space.
   */
  class DwellFogTracker {
    constructor(options) {
      this.sceneId = options?.sceneId || 'unknown';
      this.sceneName = options?.sceneName || 'Scene';
      this.width = Math.max(100, Number(options?.width) || 2000);
      this.height = Math.max(100, Number(options?.height) || 2000);
      this.gridSize = Math.max(20, Number(options?.gridSize) || 100);
      this.minDwellMs = Math.max(0, Number(options?.minDwellMs ?? 2000));

      this.cols = Math.max(1, Math.ceil(this.width / this.gridSize));
      this.rows = Math.max(1, Math.ceil(this.height / this.gridSize));

      // Per-space accumulated dwell time in ms, keyed by "gx,gy"
      this.spaceDwellMs = new Map();
      // Cells confirmed seen (either stood on >= minDwellMs or inside LOS from a verified space)
      this.seenCells = new Set();
      // Verified LOS polygons or circles stored for crisp canvas masking
      this.seenRegions = [];
      // Deduplication key for already-recorded vantage regions
      this._vantageKeys = new Set();
    }

    cellKey(gx, gy) {
      return `${gx},${gy}`;
    }

    toGrid(px, py) {
      const gx = Math.max(0, Math.min(this.cols - 1, Math.floor(px / this.gridSize)));
      const gy = Math.max(0, Math.min(this.rows - 1, Math.floor(py / this.gridSize)));
      return { gx, gy };
    }

    cellCenter(gx, gy) {
      return {
        x: (gx + 0.5) * this.gridSize,
        y: (gy + 0.5) * this.gridSize
      };
    }

    /**
     * Samples current player token positions for dtMs milliseconds.
     * Each playerToken: { id, name, x, y, w, h, visionRadiusPx, losPoints }
     */
    sample(playerTokens, dtMs) {
      if (!Array.isArray(playerTokens) || dtMs <= 0) {
        return;
      }

      for (const token of playerTokens) {
        const cx = Number(token.x || 0) + Number(token.w || this.gridSize) / 2;
        const cy = Number(token.y || 0) + Number(token.h || this.gridSize) / 2;
        const { gx, gy } = this.toGrid(cx, cy);
        const key = this.cellKey(gx, gy);

        const nextDwell = (this.spaceDwellMs.get(key) || 0) + dtMs;
        this.spaceDwellMs.set(key, nextDwell);

        if (nextDwell >= this.minDwellMs) {
          this.revealFromVantage(gx, gy, cx, cy, token);
        }
      }
    }

    revealFromVantage(gx, gy, cx, cy, token) {
      // Always mark the space the player actually spent time on
      this.seenCells.add(this.cellKey(gx, gy));

      const hasPoly = Array.isArray(token?.losPoints) && token.losPoints.length >= 6;
      const radius = Math.max(this.gridSize * 1.5, Number(token?.visionRadiusPx) || this.gridSize * 6);
      const vantageSig = `${token?.id || 'p'}:${gx},${gy}:${hasPoly ? token.losPoints.length : Math.round(radius)}`;

      if (this._vantageKeys.has(vantageSig)) {
        return;
      }
      this._vantageKeys.add(vantageSig);

      if (hasPoly) {
        const bounds = computePolygonBounds(token.losPoints);
        this.seenRegions.push({
          type: 'polygon',
          points: token.losPoints.slice(),
          bounds
        });

        const minGx = Math.max(0, Math.floor(bounds.minX / this.gridSize));
        const maxGx = Math.min(this.cols - 1, Math.floor(bounds.maxX / this.gridSize));
        const minGy = Math.max(0, Math.floor(bounds.minY / this.gridSize));
        const maxGy = Math.min(this.rows - 1, Math.floor(bounds.maxY / this.gridSize));

        for (let y = minGy; y <= maxGy; y += 1) {
          for (let x = minGx; x <= maxGx; x += 1) {
            const center = this.cellCenter(x, y);
            if (isPointInFlatPolygon(center.x, center.y, token.losPoints)) {
              this.seenCells.add(this.cellKey(x, y));
            }
          }
        }
      } else {
        this.seenRegions.push({
          type: 'circle',
          cx,
          cy,
          radius
        });

        const minGx = Math.max(0, Math.floor((cx - radius) / this.gridSize));
        const maxGx = Math.min(this.cols - 1, Math.floor((cx + radius) / this.gridSize));
        const minGy = Math.max(0, Math.floor((cy - radius) / this.gridSize));
        const maxGy = Math.min(this.rows - 1, Math.floor((cy + radius) / this.gridSize));
        const r2 = radius * radius;

        for (let y = minGy; y <= maxGy; y += 1) {
          for (let x = minGx; x <= maxGx; x += 1) {
            const center = this.cellCenter(x, y);
            const dx = center.x - cx;
            const dy = center.y - cy;
            if (dx * dx + dy * dy <= r2) {
              this.seenCells.add(this.cellKey(x, y));
            }
          }
        }
      }
    }

    isPointSeen(px, py) {
      for (const region of this.seenRegions) {
        if (region.type === 'polygon') {
          const b = region.bounds;
          if (px >= b.minX && px <= b.maxX && py >= b.minY && py <= b.maxY) {
            if (isPointInFlatPolygon(px, py, region.points)) {
              return true;
            }
          }
        } else if (region.type === 'circle') {
          const dx = px - region.cx;
          const dy = py - region.cy;
          if (dx * dx + dy * dy <= region.radius * region.radius) {
            return true;
          }
        }
      }
      const { gx, gy } = this.toGrid(px, py);
      return this.seenCells.has(this.cellKey(gx, gy));
    }

    getSeenBounds(paddingPx = 150) {
      if (this.seenRegions.length === 0 && this.seenCells.size === 0) {
        return {
          hasSeen: false,
          x: 0,
          y: 0,
          width: this.width,
          height: this.height
        };
      }

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      for (const region of this.seenRegions) {
        if (region.type === 'polygon') {
          minX = Math.min(minX, region.bounds.minX);
          minY = Math.min(minY, region.bounds.minY);
          maxX = Math.max(maxX, region.bounds.maxX);
          maxY = Math.max(maxY, region.bounds.maxY);
        } else {
          minX = Math.min(minX, region.cx - region.radius);
          minY = Math.min(minY, region.cy - region.radius);
          maxX = Math.max(maxX, region.cx + region.radius);
          maxY = Math.max(maxY, region.cy + region.radius);
        }
      }

      const x = Math.max(0, Math.floor(minX - paddingPx));
      const y = Math.max(0, Math.floor(minY - paddingPx));
      const right = Math.min(this.width, Math.ceil(maxX + paddingPx));
      const bottom = Math.min(this.height, Math.ceil(maxY + paddingPx));

      return {
        hasSeen: true,
        x,
        y,
        width: Math.max(this.gridSize, right - x),
        height: Math.max(this.gridSize, bottom - y)
      };
    }

    getStats() {
      const totalCells = this.cols * this.rows;
      const seenCount = this.seenCells.size;
      return {
        sceneId: this.sceneId,
        sceneName: this.sceneName,
        seenCells: seenCount,
        totalCells,
        coveragePercent: totalCells > 0 ? Math.round((seenCount / totalCells) * 100) : 0,
        verifiedVantages: this.seenRegions.length,
        minDwellMs: this.minDwellMs
      };
    }

    exportMaskData() {
      return {
        sceneId: this.sceneId,
        sceneName: this.sceneName,
        width: this.width,
        height: this.height,
        gridSize: this.gridSize,
        minDwellMs: this.minDwellMs,
        seenRegions: this.seenRegions,
        stats: this.getStats(),
        bounds: this.getSeenBounds()
      };
    }
  }

  const api = {
    DwellFogTracker,
    isPointInFlatPolygon
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.FoundryLoreFog = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
