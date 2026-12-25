// Données initiales de l'application ciné-supporteur.com

window.CINE_DATA = (function () {
const PLATFORMS = {
  netflix: {
    id: 'netflix',
    name: 'Netflix',
    category: 'film',
    color: '#E50914',
    bg: 'rgba(229, 9, 20, 0.16)',
    border: 'rgba(229, 9, 20, 0.42)',
    short: 'NF'
  },
  prime: {
    id: 'prime',
    name: 'Amazon Prime',
    category: 'film',
    color: '#00A8E1',
    bg: 'rgba(0, 168, 225, 0.16)',
    border: 'rgba(0, 168, 225, 0.42)',
    short: 'PV'
  },
  bein: {
    id: 'bein',
    name: 'beIN Sports',
    category: 'match',
    color: '#A855F7',
    bg: 'rgba(168, 85, 247, 0.16)',
    border: 'rgba(168, 85, 247, 0.42)',
    short: 'bS'
  },
  sky: {
    id: 'sky',
    name: 'Sky Sports',
    category: 'match',
    color: '#38BDF8',
    bg: 'rgba(56, 189, 248, 0.16)',
    border: 'rgba(56, 189, 248, 0.42)',
    short: 'SK'
  },
  disney: {
    id: 'disney',
    name: 'Disney+',
    category: 'film',
    color: '#60A5FA',
    bg: 'rgba(37, 99, 235, 0.18)',
    border: 'rgba(96, 165, 250, 0.48)',
    short: 'D+'
  }
};

const CATALOG = [
  {
    id: 'match-rma-fcb',
    type: 'match',
    title: 'Real Madrid vs FC Barcelone',
    subtitle: 'El Clásico • Finale de la Coupe',
    platform: 'bein',
    live: true,
    durationSec: 5400,
    viewerCount: 14820,
    rating: '4K LIVE',
    accent: '#9333EA',
    gradient: 'linear-gradient(135deg, #2e1065 0%, #4c1d95 45%, #be123c 100%)',
    score: { home: 'RMA', away: 'FCB', homeScore: 2, awayScore: 1, minute: '67\'' },
    description: 'Vivez El Clásico en direct avec vos amis ou entre supporters. Réactions audio/vidéo en temps réel et ambiance stade.'
  },
  {
    id: 'film-dune-2',
    type: 'film',
    title: 'Horizons de Sable',
    subtitle: 'Sci-Fi • 2h 18m • VF / VOSTFR',
    platform: 'netflix',
    live: false,
    durationSec: 8280,
    viewerCount: 8340,
    rating: '4.9 ★',
    accent: '#E50914',
    gradient: 'linear-gradient(135deg, #431407 0%, #9a3412 50%, #f59e0b 100%)',
    description: 'Une épopée cinématographique idéale à partager à distance entre amis ou en famille, avec réactions en direct.'
  },
  {
    id: 'match-psg-mci',
    type: 'match',
    title: 'Paris SG vs Manchester City',
    subtitle: 'Ligue des Champions • Demi-finale',
    platform: 'sky',
    live: true,
    durationSec: 5400,
    viewerCount: 11250,
    rating: 'HD LIVE',
    accent: '#0284C7',
    gradient: 'linear-gradient(135deg, #082f49 0%, #0369a1 55%, #1d4ed8 100%)',
    score: { home: 'PSG', away: 'MCI', homeScore: 1, awayScore: 1, minute: '52\'' },
    description: 'Choc européen au sommet avec salons publics de supporters et salons privés modérés par votre administrateur.'
  },
  {
    id: 'film-nuit-tokyo',
    type: 'film',
    title: 'Dernier Train pour Tokyo',
    subtitle: 'Thriller • 1h 54m • VOSTFR',
    platform: 'prime',
    live: false,
    durationSec: 6840,
    viewerCount: 4120,
    rating: '4.7 ★',
    accent: '#00A8E1',
    gradient: 'linear-gradient(135deg, #0f172a 0%, #1e3a8a 45%, #ec4899 100%)',
    description: 'Parfait pour une soirée couple à distance avec mini-écran vidéo et caméra automatique lorsque vous réagissez.'
  },
  {
    id: 'match-mar-sen',
    type: 'match',
    title: 'Maroc vs Sénégal',
    subtitle: 'Match de Gala • En direct',
    platform: 'bein',
    live: true,
    durationSec: 5400,
    viewerCount: 22410,
    rating: '4K LIVE',
    accent: '#10B981',
    gradient: 'linear-gradient(135deg, #064e3b 0%, #047857 50%, #dc2626 100%)',
    score: { home: 'MAR', away: 'SEN', homeScore: 2, awayScore: 0, minute: '78\'' },
    description: 'Les Lions de l’Atlas dans une ambiance de feu ! Rejoignez le salon des supporters et célébrez chaque action en direct.'
  },
  {
    id: 'film-etoiles-sud',
    type: 'film',
    title: 'Les Étoiles du Sud',
    subtitle: 'Comédie Dramatique • 1h 46m',
    platform: 'netflix',
    live: false,
    durationSec: 6360,
    viewerCount: 2980,
    rating: '4.6 ★',
    accent: '#F59E0B',
    gradient: 'linear-gradient(135deg, #1f2937 0%, #7c2d12 55%, #d97706 100%)',
    description: 'Un moment chaleureux en famille même à des milliers de kilomètres. Partagez les rires et l’écran en temps réel.'
  },
  {
    id: 'film-disney-aventure',
    type: 'film',
    title: 'Royaume des Étoiles',
    subtitle: 'Animation & Famille • 1h 48m • VF',
    platform: 'disney',
    live: false,
    durationSec: 6480,
    viewerCount: 6540,
    rating: '4.9 ★',
    accent: '#2563EB',
    gradient: 'linear-gradient(135deg, #0b1942 0%, #1d4ed8 52%, #38bdf8 100%)',
    description: 'Soirée Disney+ en famille ou entre amis à distance grâce au Mode Synchro 3-2-1 avec mini-écrans vidéo.'
  }
];

const MOCK_NAMES = [
  'Yassine', 'Salma', 'Karim', 'Nadia', 'Omar', 'Lina', 'Mehdi', 'Inès',
  'Amine', 'Sara', 'Bilal', 'Kenza', 'Rachid', 'Chloé', 'Lucas', 'Sofiane',
  'Hajar', 'Anas', 'Meryem', 'Tarik', 'Zineb', 'Walid', 'Rania', 'Hamza',
  'Sami', 'Aya', 'Adam', 'Farah', 'Nassim', 'Julie', 'Thomas', 'Ilyas', 'Manal', 'Dina'
];

const AVATAR_COLORS = [
  '#FF3B5C', '#F5B942', '#10B981', '#38BDF8', '#A855F7',
  '#EC4899', '#F97316', '#14B8A6', '#6366F1', '#EAB308'
];

function createInitialRooms() {
  return [
    {
      id: 'PUB-CLASICO',
      name: 'Virage El Clásico 🇲🇦🇪🇸',
      contentId: 'match-rma-fcb',
      platform: 'bein',
      visibility: 'public',
      inviteCode: null,
      ownerName: 'Yassine (Admin)',
      ownerHasPlatform: true,
      maxParticipants: 40,
      currentParticipants: 31,
      durationSec: 1800,
      remainingSec: 1420,
      status: 'live',
      rules: 'Respect obligatoire. Pas de spam dans le chat ni de bruits parasites.'
    },
    {
      id: 'PUB-CINE4',
      name: 'Soirée Ciné entre Amis (4 pers.)',
      contentId: 'film-dune-2',
      platform: 'netflix',
      visibility: 'public',
      inviteCode: null,
      ownerName: 'Salma (Admin)',
      ownerHasPlatform: true,
      maxParticipants: 8,
      currentParticipants: 4,
      durationSec: 3600,
      remainingSec: 2940,
      status: 'live',
      rules: 'Ambiance détendue, micro ouvert pour les réactions !'
    },
    {
      id: 'PUB-LIONS',
      name: 'Supporters Lions de l’Atlas',
      contentId: 'match-mar-sen',
      platform: 'bein',
      visibility: 'public',
      inviteCode: null,
      ownerName: 'Karim (Admin)',
      ownerHasPlatform: true,
      maxParticipants: 50,
      currentParticipants: 26,
      durationSec: 1200,
      remainingSec: 690,
      status: 'live',
      rules: 'Fair-play et bonne humeur. L’admin peut retirer tout compte irrespectueux.'
    },
    {
      id: 'PRV-COUPLE',
      name: 'Notre Film à Distance ❤️',
      contentId: 'film-nuit-tokyo',
      platform: 'prime',
      visibility: 'private',
      inviteCode: 'LOVE26',
      ownerName: 'Amine (Admin)',
      ownerHasPlatform: true,
      maxParticipants: 2,
      currentParticipants: 2,
      durationSec: 4200,
      remainingSec: 3500,
      status: 'live',
      rules: 'Salon privé sur invitation uniquement.'
    }
  ];
}

return { PLATFORMS, CATALOG, MOCK_NAMES, AVATAR_COLORS, createInitialRooms };
})();
