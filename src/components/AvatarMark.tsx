import { useState } from 'react';
import { User } from 'lucide-react';

export const DEFAULT_AVATAR_SRC = '/src/assets/images/dot_beret_avatar_1798172454112.jpg';

interface AvatarMarkProps {
  src?: string;
  size?: number;
  alt?: string;
  className?: string;
}

export function AvatarMark({
  src = DEFAULT_AVATAR_SRC,
  size = 40,
  alt = 'Avatar do Dot usando boina azul-marinho',
  className = '',
}: AvatarMarkProps) {
  const [failed, setFailed] = useState(false);

  return (
    <div
      style={{ width: size, height: size }}
      className={`relative shrink-0 overflow-hidden rounded-full bg-[#0B1324] ring-1 ring-[#2B4269]/80 ${className}`}
    >
      {failed ? (
        <div className="flex h-full w-full items-center justify-center bg-[#111D33] text-[#94A7C4]">
          <User size={Math.round(size * 0.48)} aria-hidden="true" />
        </div>
      ) : (
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full scale-[1.16] object-cover object-center select-none pointer-events-none"
        />
      )}
    </div>
  );
}
