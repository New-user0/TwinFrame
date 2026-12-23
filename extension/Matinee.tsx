// Original two-seat illustration used by the pairing screen.
export function Matinee() {
  return (
    <svg
      className="matinee"
      viewBox="0 0 340 136"
      role="img"
      aria-label="Two friends at a late show"
    >
      <defs>
        <clipPath id="screen">
          <rect x="1" y="1" width="338" height="134" rx="8" />
        </clipPath>
        <path id="spark" d="M0-6 1.4-1.4 6 0 1.4 1.4 0 6 -1.4 1.4 -6 0 -1.4-1.4Z" />
        <g id="seat" stroke="#102027" strokeWidth="3">
          <path d="M-31 24V0Q-31-9-23-10Q0-14 23-10Q31-9 31 0V24" fill="#42635f" />
          <path
            d="M-25 6V1Q-25-5-20-5Q0-9 20-5Q25-5 25 1V6"
            fill="none"
            stroke="#7aa39a"
            strokeWidth="1"
          />
        </g>
      </defs>
      <g clipPath="url(#screen)">
        <rect width="340" height="136" fill="#8bcdc0" />
        <circle cx="230" cy="51" r="39" fill="#fff2cc" />
        <path fill="#5aa99f" d="M0 78Q96 28 197 84Q264 41 340 65V130H0" />
        <path fill="#296365" d="M0 55Q40 59 111 89T258 80Q290 62 340 54V135H0" />
        <path fill="#17393d" d="M0 105Q64 71 150 87Q248 112 340 70V136H0" />
        <g fill="#fff7cc">
          {[
            [60, 26],
            [130, 36],
            [182, 14],
            [287, 27],
            [94, 52],
          ].map(([x, y]) => (
            <use key={x} href="#spark" x={x} y={y} />
          ))}
        </g>
        <g fill="#17292e">
          <path d="M63 81V48L45 36H29V81ZM84 85V53H68V84ZM50 41V25H47V41M88 85V60H110V88" />
          <path d="M245 83V59H269V82M273 85V49H286V85M290 79V32H315V76" />
        </g>
        <path
          d="M43 52h6m-6 8h6m26 0h3m-3 6h3m18 0h5m149 0h6m-6 6h6m41-31h10m-10 7h10m-10 7h4"
          stroke="#ffce70"
          strokeWidth="3"
        />
        <path
          fill="#102027"
          d="M0 0H33Q30 48 10 75L26 136H0ZM340 0H307Q310 48 330 75L314 136H340ZM0 106H340V136H0Z"
        />
        <path d="M8 0L4 65M22 0L10 65M332 0L336 65M318 0L330 65" stroke="#3b5456" strokeWidth="2" />
        <path
          fill="#102027"
          d="M111 109Q115 96 126 94C111 46 165 48 155 91L169 109M166 111Q177 93 183 92C172 62 203 53 211 74C223 103 211 90 229 112"
        />
        <path
          d="M126 84Q120 60 144 62M203 69Q216 71 213 86"
          stroke="#ffca5c"
          strokeWidth="2"
          fill="none"
        />
        {[2, 70, 137, 203, 270, 338].map((x) => (
          <use key={x} href="#seat" x={x} y="115" />
        ))}
        <g fill="#f8c964" stroke="#102027" strokeWidth="2">
          <path d="M108 136V120Q108 111 116 111H156Q166 111 166 120V136M174 136V120Q174 111 183 111H224Q232 111 232 120V136" />
        </g>
      </g>
    </svg>
  )
}
