/**
 * useVisitorTracking — fires once on page load to put this visitor on the map.
 * Location is the browser's time zone, turned into a city by the server (timezones.ts).
 * Nothing is sent to an IP location service.
 */

import { useEffect } from 'react';
import { projectId, publicAnonKey } from '../../../utils/supabase/info';

const BASE = `https://${projectId}.supabase.co/functions/v1/make-server-715f71b9`;
const HEADERS = { Authorization: `Bearer ${publicAnonKey}` };

function getGuestId(): string {
    try {
        const stored = localStorage.getItem('jc_guest_profile_v1');
        if (stored) return JSON.parse(stored).id || 'Unknown';
    } catch { }
    try {
        const fp = localStorage.getItem('jc_fp_v2');
        if (fp) return fp;
    } catch { }
    const newId = 'v_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    try { localStorage.setItem('jc_fp_v2', newId); } catch { }
    return newId;
}

// Rough location for the visitor map: the time zone the browser already knows. No IP lookup, no outside service.
function timeZone(): string {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
}

export function useVisitorTracking() {
    useEffect(() => {
        const guestId = getGuestId();

        // Debounce: don't re-log if we logged within the last 6 hours
        const lastLogKey = 'jc_visit_logged_at';
        try {
            const lastLog = parseInt(localStorage.getItem(lastLogKey) || '0', 10);
            if (Date.now() - lastLog < 6 * 60 * 60 * 1000) return;
        } catch { }

        fetch(`${BASE}/visits/log`, {
            method: 'POST',
            headers: { ...HEADERS, 'Content-Type': 'application/json' },
            body: JSON.stringify({ guestId, timeZone: timeZone() }),
        }).catch(() => { /* non-critical */ });
        try { localStorage.setItem(lastLogKey, String(Date.now())); } catch { }
    }, []);
}
