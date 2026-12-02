// Board, groups and cards for Boomtown. Shared by the server (require) and the browser (window.BOARD).
(function (root) {
  const GROUPS = {
    clay:   { name: 'Clay',   color: '#9a5b3a', house: 50 },
    sky:    { name: 'Sky',    color: '#3fb6e0', house: 50 },
    rose:   { name: 'Rose',   color: '#e2589c', house: 100 },
    amber:  { name: 'Amber',  color: '#f08a24', house: 100 },
    ruby:   { name: 'Ruby',   color: '#df3434', house: 150 },
    sun:    { name: 'Sun',    color: '#efc12f', house: 150 },
    fern:   { name: 'Fern',   color: '#27a35f', house: 200 },
    cobalt: { name: 'Cobalt', color: '#3347d6', house: 200 },
  };

  const P = (name, group, price, rent) => ({ type: 'prop', name, group, price, rent });
  const S = (name) => ({ type: 'station', name, price: 200 });
  const U = (name, kind) => ({ type: 'utility', name, kind, price: 150 });

  const SPACES = [
    { type: 'start', name: 'Start' },
    P('Mudflat Row', 'clay', 60, [2, 10, 30, 90, 160, 250]),
    { type: 'card', deck: 'notice', name: 'Town Notice' },
    P('Quarry Lane', 'clay', 60, [4, 20, 60, 180, 320, 450]),
    { type: 'tax', name: 'City Tax', amount: 200 },
    S('North Ferry'),
    P('Willow Walk', 'sky', 100, [6, 30, 90, 270, 400, 550]),
    { type: 'card', deck: 'lucky', name: 'Lucky Break' },
    P('Fern Street', 'sky', 100, [6, 30, 90, 270, 400, 550]),
    P('Lantern Alley', 'sky', 120, [8, 40, 100, 300, 450, 600]),
    { type: 'jail', name: 'Lockup' },
    P('Orchard Way', 'rose', 140, [10, 50, 150, 450, 625, 750]),
    U('Windmill Co.', 'power'),
    P("Baker's Court", 'rose', 140, [10, 50, 150, 450, 625, 750]),
    P('Tinsmith Road', 'rose', 160, [12, 60, 180, 500, 700, 900]),
    S('Tram Depot'),
    P('Harbor Steps', 'amber', 180, [14, 70, 200, 550, 750, 950]),
    { type: 'card', deck: 'notice', name: 'Town Notice' },
    P('Kite Hill', 'amber', 180, [14, 70, 200, 550, 750, 950]),
    P('Clocktower St', 'amber', 200, [16, 80, 220, 600, 800, 1000]),
    { type: 'rest', name: 'Town Square' },
    P('Foundry Avenue', 'ruby', 220, [18, 90, 250, 700, 875, 1050]),
    { type: 'card', deck: 'lucky', name: 'Lucky Break' },
    P('Brass Market', 'ruby', 220, [18, 90, 250, 700, 875, 1050]),
    P('Signal Square', 'ruby', 240, [20, 100, 300, 750, 925, 1100]),
    S('Cable Car'),
    P('Sunflower Drive', 'sun', 260, [22, 110, 330, 800, 975, 1150]),
    P('Gallery Row', 'sun', 260, [22, 110, 330, 800, 975, 1150]),
    U('Reservoir', 'water'),
    P('Observatory Rd', 'sun', 280, [24, 120, 360, 850, 1025, 1200]),
    { type: 'gotojail', name: 'Go to Lockup' },
    P('Cedar Heights', 'fern', 300, [26, 130, 390, 900, 1100, 1275]),
    P('Lakeshore Drive', 'fern', 300, [26, 130, 390, 900, 1100, 1275]),
    { type: 'card', deck: 'notice', name: 'Town Notice' },
    P('Pinecrest Avenue', 'fern', 320, [28, 150, 450, 1000, 1200, 1400]),
    S('Airfield'),
    { type: 'card', deck: 'lucky', name: 'Lucky Break' },
    P('Summit Terrace', 'cobalt', 350, [35, 175, 500, 1100, 1300, 1500]),
    { type: 'tax', name: 'Yacht Fee', amount: 100 },
    P('Crown Point', 'cobalt', 400, [50, 200, 600, 1400, 1700, 2000]),
  ];

  const LUCKY = [
    { text: 'Advance to Start and collect $200.', t: 'move', to: 0 },
    { text: 'Hop on a tram to Signal Square.', t: 'move', to: 24 },
    { text: 'Take a stroll to Orchard Way.', t: 'move', to: 11 },
    { text: 'Ride up to Crown Point.', t: 'move', to: 39 },
    { text: 'Catch a flight from the Airfield.', t: 'move', to: 35 },
    { text: 'Head to the nearest station. If it is owned, pay double rent.', t: 'nearest', kind: 'station' },
    { text: 'Head to the nearest station. If it is owned, pay double rent.', t: 'nearest', kind: 'station' },
    { text: 'Head to the nearest utility. If it is owned, pay 10 times your roll.', t: 'nearest', kind: 'utility' },
    { text: 'Your weekend side hustle paid off. Collect $50.', t: 'cash', amt: 50 },
    { text: 'Your savings bond matured. Collect $150.', t: 'cash', amt: 150 },
    { text: 'Free Pass: keep this card to leave Lockup for free.', t: 'jailcard' },
    { text: 'Wrong turn! Go back 3 spaces.', t: 'back', n: 3 },
    { text: 'Caught jaywalking. Go straight to Lockup.', t: 'jail' },
    { text: 'Your roof is leaking. Pay $25 per house and $100 per hotel.', t: 'repairs', house: 25, hotel: 100 },
    { text: 'Parking ticket. Pay $15.', t: 'cash', amt: -15 },
    { text: 'You were voted block captain. Pay every player $50.', t: 'each', amt: -50 },
  ];

  const NOTICE = [
    { text: 'Advance to Start and collect $200.', t: 'move', to: 0 },
    { text: 'The town refunds an overcharged water bill. Collect $200.', t: 'cash', amt: 200 },
    { text: 'Dentist visit. Pay $50.', t: 'cash', amt: -50 },
    { text: 'Your garage sale was a hit. Collect $50.', t: 'cash', amt: 50 },
    { text: 'Free Pass: keep this card to leave Lockup for free.', t: 'jailcard' },
    { text: 'Overdue library books. Go straight to Lockup.', t: 'jail' },
    { text: 'Block party! Every player chips in $10 for you.', t: 'each', amt: 10 },
    { text: 'You won the bake sale. Collect $100.', t: 'cash', amt: 100 },
    { text: 'Small tax refund. Collect $20.', t: 'cash', amt: 20 },
    { text: 'The vet bill arrived. Pay $100.', t: 'cash', amt: -100 },
    { text: 'School fundraiser. Pay $50.', t: 'cash', amt: -50 },
    { text: 'A neighbor hires you to fix a fence. Collect $25.', t: 'cash', amt: 25 },
    { text: 'Street repairs. Pay $40 per house and $115 per hotel.', t: 'repairs', house: 40, hotel: 115 },
    { text: 'Second place in the pie contest. Collect $10.', t: 'cash', amt: 10 },
    { text: "You inherit a rare teapot collection. Collect $100.", t: 'cash', amt: 100 },
    { text: 'Your old comics sold online. Collect $100.', t: 'cash', amt: 100 },
  ];

  const TOKEN_COLORS = ['#e4572e', '#2e86de', '#20a464', '#e8a317', '#8a4fd8', '#e0428a'];

  const BOARD = { GROUPS, SPACES, LUCKY, NOTICE, TOKEN_COLORS, START_CASH: 1500, PASS_START: 200, JAIL_FEE: 50 };
  if (typeof module !== 'undefined' && module.exports) module.exports = BOARD;
  else root.BOARD = BOARD;
})(typeof window !== 'undefined' ? window : globalThis);
