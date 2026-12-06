import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Link } from 'react-router';
import { X, Flame, Shirt, Radio, type LucideIcon } from 'lucide-react';

interface Props {
  visible: boolean;
  onClose: () => void;
  sponsorWord?: string; // for crossword "Daily Power Word"
}

// House promos only: real pages on this site. No invented sponsors; a paid sponsor
// replaces one of these when there is a real one.
const PROMOS: { name: string; tag: string; to: string; Icon: LucideIcon }[] = [
  { name: 'Jersey Club Radio', tag: 'Jersey club, live 24/7. No account needed.', to: '/', Icon: Radio },
  { name: 'Rising Now', tag: 'This week’s fastest-rising Jersey club tracks.', to: '/hot', Icon: Flame },
  { name: 'Merch', tag: 'Hoodies and tees from Jersey Club Radio.', to: '/merch', Icon: Shirt },
];

export function AdInterstitial({ visible, onClose, sponsorWord }: Props) {
  const [countdown, setCountdown] = useState(5);
  const [canSkip, setCanSkip] = useState(false);
  const [promo] = useState(() => PROMOS[Math.floor(Math.random() * PROMOS.length)]);

  useEffect(() => {
    if (!visible) { setCountdown(5); setCanSkip(false); return; }
    const iv = setInterval(() => {
      setCountdown(c => {
        if (c <= 1) { clearInterval(iv); setCanSkip(true); return 0; }
        return c - 1;
      });
    }, 1000);
    return () => clearInterval(iv);
  }, [visible]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[200] flex items-center justify-center"
          style={{ background: 'rgba(6,0,15,0.96)' }}
        >
          {/* Neon scanlines */}
          <div className="absolute inset-0 pointer-events-none"
            style={{ backgroundImage: 'repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(157,0,255,0.04) 2px, rgba(157,0,255,0.04) 4px)' }} />

          <motion.div
            initial={{ scale: 0.8, y: 40 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.8, y: 40 }}
            className="relative w-full max-w-lg mx-4 rounded-2xl overflow-hidden"
            style={{ border: '2px solid #9D00FF', boxShadow: '0 0 60px #9D00FF80' }}
          >
            {/* Top bar */}
            <div className="px-4 py-2 flex items-center justify-between text-xs"
              style={{ background: '#1a003a' }}>
              <span className="text-[#9D00FF] font-bold">Drop break</span>
              <span className="text-[#8F82A8]">{countdown > 0 ? `Back to the game in ${countdown}s` : 'Ready when you are'}</span>
            </div>

            {/* Ad content */}
            <div className="px-8 py-10 text-center"
              style={{ background: 'linear-gradient(135deg, #0D001E 0%, #1a003a 50%, #0D001E 100%)' }}>
              {sponsorWord ? (
                <>
                  <p className="text-[#9D00FF] text-xs font-bold mb-3">Daily power word</p>
                  <p className="text-5xl font-black text-white mb-6 tracking-wider" style={{ textShadow: '0 0 30px #9D00FF' }}>
                    {sponsorWord}
                  </p>
                  <Link to="/hot" onClick={onClose}
                    className="inline-block px-4 py-2 rounded-xl text-xs font-bold text-white border border-[#9D00FF]/40 hover:border-[#9D00FF] transition-colors focus-visible:outline-2 focus-visible:outline-[#C084FC]"
                    style={{ background: '#2a0060' }}>
                    See this week’s Rising Now chart
                  </Link>
                </>
              ) : (
                <>
                  <promo.Icon className="w-14 h-14 mx-auto mb-4 text-[#C084FC]" aria-hidden="true" />
                  <p className="text-3xl font-black text-white mb-3" style={{ textShadow: '0 0 20px #9D00FF' }}>
                    {promo.name}
                  </p>
                  <p className="text-[#C084FC] text-sm mb-6">{promo.tag}</p>
                  <Link to={promo.to} onClick={onClose}
                    className="inline-block px-4 py-2 rounded-xl text-xs font-bold text-white border border-[#9D00FF]/40 hover:border-[#9D00FF] transition-colors focus-visible:outline-2 focus-visible:outline-[#C084FC]"
                    style={{ background: '#2a0060' }}>
                    Open {promo.name}
                  </Link>
                </>
              )}
            </div>

            {/* Skip button */}
            <div className="px-4 py-3 flex items-center justify-between"
              style={{ background: '#0D001E', borderTop: '1px solid #2a0060' }}>
              <span className="text-xs text-[#8F82A8]">From Jersey Club Radio</span>
              <button
                onClick={canSkip ? onClose : undefined}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-[#C084FC] ${
                  canSkip
                    ? 'text-white bg-[#9D00FF] hover:bg-[#B030FF] cursor-pointer'
                    : 'text-[#3B2F50] bg-[#1a003a] cursor-not-allowed'
                }`}
              >
                <X className="w-3 h-3" aria-hidden="true" />
                {canSkip ? 'Back to the game' : `${countdown}s`}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
