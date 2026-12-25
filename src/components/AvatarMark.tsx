import { useState } from 'react';
import { User } from 'lucide-react';

export const DEFAULT_AVATAR_SRC = '/assets/dotktop-avatar.png';

interface AvatarMarkProps {
  src?: string;
  size?: number;
  alt?: string;
  className?: string;
}

export function AvatarMark({
  src = DEFAULT_AVATAR_SRC,
  size = 40,
  alt = 'Avatar do DOTKtop usando boina escura',
  className = '',
}: AvatarMarkProps) {
  const [failed, setFailed] = useState(false);

  return (
    <div
      style={{ width: size, height: size }}
      className={`relative shrink-0 overflow-hidden rounded-full bg-[#131720] ring-1 ring-[#2B3344] ${className}`}
    >
      {failed ? (
        <div className="flex h-full w-full items-center justify-center bg-[#161B24] text-[#94A3B8]">
          <User size={Math.round(size * 0.48)} aria-hidden="true" />
        </div>
      ) : (
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full scale-[1.06] object-cover object-center select-none pointer-events-none"
        />
      )}
    </div>
  );
}
