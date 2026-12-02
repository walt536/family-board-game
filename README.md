# Boomtown

A property trading board game for the family. Everyone plays together from their own phone or computer: one person starts a game and gets a 4-letter code, everyone else types the code to join.

## Put it online (free, works from a phone)

1. Open this link and sign in to Render (choose "Sign in with GitHub"):
   https://render.com/deploy?repo=https://github.com/walt536/family-board-game
2. Tap **Deploy Blueprint** (or **Apply**). Wait a few minutes until it says **Live**.
3. Open the service and copy its address (it looks like `https://family-board-game-xxxx.onrender.com`). Share that link with the family.

If the link above does not work: in Render tap **New → Web Service → Public Git Repository**, paste `https://github.com/walt536/family-board-game`, set Build Command `npm install`, Start Command `npm start`, choose the **Free** instance type, and tap **Deploy**.

## Playing

- One person types their name and taps **Start a new game**, then shares the code (or the **Share invite link** button).
- Everyone else opens the site, types their name and the code, and taps **Join**.
- The host taps **Start game** once 2 to 6 players are in.
- If someone closes the page, they can reopen the site on the same device and they are put straight back in their seat.
- Short on players? The host can tap **Add computer player** in the lobby (up to 6 players in total). Computer players take their own turns, bid in auctions, build houses, and make and answer trade offers. They pause while nobody has the game open. If every person goes bankrupt, the game ends.

## Rules in short

- Everyone starts with $1,500 and collects $200 for passing Start.
- Land on a property nobody owns: buy it, or let everyone bid in an auction.
- Land on someone else's property: pay rent. Rent doubles when the owner has the whole color group.
- Own a whole color group to build houses (evenly), then a hotel.
- Stations: $25 / $50 / $100 / $200 rent for owning 1 / 2 / 3 / 4. Utilities: 4× or 10× the dice.
- Lockup: roll doubles, pay $50, or use a Free Pass. After three failed tries you pay $50 and move.
- Three doubles in a row sends you to Lockup.
- Can't pay? Sell buildings or mortgage properties. If that is not enough, you are bankrupt and out.
- Last player left wins. The host can also end the game at any time, and the richest player wins.

## Good to know

- On Render's free plan the server sleeps after about 15 minutes with nobody on the site, and the first visit after that takes up to a minute to wake it. While anyone has a game open, the page keeps it awake.
- Games are kept in the server's memory. If the server sleeps or restarts, games in progress are lost, so finish a game in one sitting.

## Run it on a computer instead

```
npm install
npm start
```

Then open http://localhost:3000. Phones on the same Wi-Fi can join using the computer's local address, e.g. `http://192.168.1.20:3000`.
