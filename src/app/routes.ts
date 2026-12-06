import { createBrowserRouter } from 'react-router';
import Root, { PlayerWrapper } from './Root';
import { lazy } from 'react';

const Home = lazy(() => import('./pages/Home').then(m => ({ default: m.Home })));
const NewReleases = lazy(() => import('./pages/NewReleases').then(m => ({ default: m.NewReleases })));
const Search = lazy(() => import('./pages/Search').then(m => ({ default: m.Search })));
const Queue = lazy(() => import('./pages/Queue').then(m => ({ default: m.Queue })));
const Chat = lazy(() => import('./pages/Chat').then(m => ({ default: m.Chat })));
const Games = lazy(() => import('./pages/Games').then(m => ({ default: m.Games })));
const Spades = lazy(() => import('./pages/games/Spades').then(m => ({ default: m.Spades })));
const Blackjack = lazy(() => import('./pages/games/Blackjack').then(m => ({ default: m.Blackjack })));
const Crossword = lazy(() => import('./pages/games/Crossword').then(m => ({ default: m.Crossword })));
const BeatMaker = lazy(() => import('./pages/games/BeatMaker').then(m => ({ default: m.BeatMaker })));
const Chess = lazy(() => import('./pages/games/Chess').then(m => ({ default: m.Chess })));
const Checkers = lazy(() => import('./pages/games/Checkers').then(m => ({ default: m.Checkers })));
const DanceVideos = lazy(() => import('./pages/DanceVideos').then(m => ({ default: m.DanceVideos })));
const Merch = lazy(() => import('./pages/Merch').then(m => ({ default: m.Merch })));
const Crate = lazy(() => import('./pages/Crate').then(m => ({ default: m.Crate })));
const TermsOfService = lazy(() => import('./pages/TermsOfService').then(m => ({ default: m.TermsOfService })));
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy').then(m => ({ default: m.PrivacyPolicy })));
const Pricing = lazy(() => import('./pages/Pricing').then(m => ({ default: m.Pricing })));
const RefundPolicy = lazy(() => import('./pages/RefundPolicy').then(m => ({ default: m.RefundPolicy })));
const About = lazy(() => import('./pages/About').then(m => ({ default: m.About })));
const Admin = lazy(() => import('./pages/Admin').then(m => ({ default: m.Admin })));
const Artists = lazy(() => import('./pages/Artists').then(m => ({ default: m.Artists })));
const ArtistDetail = lazy(() => import('./pages/ArtistDetail').then(m => ({ default: m.ArtistDetail })));
const HotPage = lazy(() => import('./pages/Hot').then(m => ({ default: m.HotPage })));
const HotArchivePage = lazy(() => import('./pages/Hot').then(m => ({ default: m.HotArchivePage })));
const ProducerPage = lazy(() => import('./pages/Hot').then(m => ({ default: m.ProducerPage })));
const ProducersIndexPage = lazy(() => import('./pages/Hot').then(m => ({ default: m.ProducersIndexPage })));
const NewsIndexPage = lazy(() => import('./pages/News').then(m => ({ default: m.NewsIndexPage })));
const ArticlePage = lazy(() => import('./pages/News').then(m => ({ default: m.ArticlePage })));
const ContactPage = lazy(() => import('./pages/Contact').then(m => ({ default: m.ContactPage })));
const GuidePage = lazy(() => import('./pages/Guide').then(m => ({ default: m.GuidePage })));
const BpmTool = lazy(() => import('./pages/BpmTool').then(m => ({ default: m.BpmTool })));
const BestSongs = lazy(() => import('./pages/BestSongs').then(m => ({ default: m.BestSongs })));
const KickPattern = lazy(() => import('./pages/KickPattern').then(m => ({ default: m.KickPattern })));
const BedSqueak = lazy(() => import('./pages/BedSqueak').then(m => ({ default: m.BedSqueak })));
const Studio = lazy(() => import('./pages/Studio').then(m => ({ default: m.Studio })));
const DrumKits = lazy(() => import('./pages/DrumKits').then(m => ({ default: m.DrumKits })));
const ListenPage = lazy(() => import('./pages/Listen').then(m => ({ default: m.ListenPage })));
const NotFound = lazy(() => import('./pages/NotFound').then(m => ({ default: m.NotFound })));

export const router = createBrowserRouter([
  {
    path: '/',
    Component: PlayerWrapper,
    children: [
      {
        Component: Root,
        children: [
          { index: true, Component: Home },
          { path: 'new-releases', Component: NewReleases },
          { path: 'search', Component: Search },
          { path: 'queue', Component: Queue },
          { path: 'chat', Component: Chat },
          { path: 'dance-videos', Component: DanceVideos },
          { path: 'merch', Component: Merch },
          { path: 'crate', Component: Crate },
          { path: 'games', Component: Games },
          { path: 'games/spades', Component: Spades },
          { path: 'games/blackjack', Component: Blackjack },
          { path: 'games/crossword', Component: Crossword },
          { path: 'games/beat-maker', Component: BeatMaker },
          { path: 'games/chess', Component: Chess },
          { path: 'games/checkers', Component: Checkers },
          { path: 'artists', Component: Artists },
          { path: 'artists/:slug', Component: ArtistDetail },
          { path: 'hot', Component: HotPage },
          { path: 'hot/archive', Component: HotArchivePage },
          { path: 'hot/:date', Component: HotPage },
          { path: 'producers', Component: ProducersIndexPage },
          { path: 'producers/:slug', Component: ProducerPage },
          { path: 'news', Component: NewsIndexPage },
          { path: 'news/:slug', Component: ArticlePage },
          { path: 'contact', Component: ContactPage },
          { path: 'listen', Component: ListenPage },
          { path: 'jersey-club-bpm', Component: BpmTool },
          { path: 'what-is-jersey-club', Component: GuidePage },
          { path: 'jersey-club-vs-baltimore-club', Component: GuidePage },
          { path: 'jersey-club-dances', Component: GuidePage },
          { path: 'best-jersey-club-songs', Component: BestSongs },
          { path: 'jersey-club-kick-pattern', Component: KickPattern },
          { path: 'jersey-club-bed-squeak', Component: BedSqueak },
          { path: 'free-jersey-club-drum-kits', Component: DrumKits },
          { path: 'studio', Component: Studio },
          { path: '*', Component: NotFound },
        ],
      },
      // Legal pages — standalone layout (no sidebar/player chrome)
      { path: 'terms', Component: TermsOfService },
      { path: 'privacy', Component: PrivacyPolicy },
      { path: 'pricing', Component: Pricing },
      { path: 'refund-policy', Component: RefundPolicy },
      { path: 'about', Component: About },
      { path: 'admin', Component: Admin },
    ],
  },
]);