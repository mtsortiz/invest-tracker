# Invest Tracker

Portfolio web con Next.js para seguir acciones, ETFs y criptomonedas con una UI estilo wealth management y tema claro/oscuro.

## Stack

- Next.js App Router
- React + TypeScript
- Estilos globales personalizados con CSS variables
- Persistencia server-side con Prisma + SQLite
- Buscador de activos con validación por nombre/ticker antes de guardar
- Persistencia real con Prisma + SQLite

## Funcionalidades

- Alta de transacciones buy/sell
- Persistencia fuera del navegador en `GET/POST/DELETE /api/transactions`
- Cálculo de posiciones abiertas, costo promedio, PnL y valor total
- Dashboard con layout tipo portfolio manager:
	- Sidebar de navegación
	- Hero de valor total
	- Performance chart
	- Allocation donut
	- Top performers
	- History feed
- Modal de nueva operación
- Búsqueda global de activos y transacciones
- Tema oscuro con la misma paleta cálida del tema claro
- Tema claro/oscuro con paleta Nordic coherente
- Refresh automático de cotizaciones cada 60 segundos
- Menú lateral desplegable con selector de tema
- Edición de transacciones desde el historial

## Cotizaciones

- Cripto: Binance con fallback a CoinGecko
- Acciones/ETF: Stooq con normalización de símbolos tipo `AAPL -> aapl.us`
- Cache server-side con TTL para reducir llamadas externas
- Cotizaciones servidas desde `POST /api/quotes`
- Búsqueda de activos servida desde `GET /api/assets/search`
- Serie histórica mensual servida desde `GET /api/performance` con precios de mercado

## Desarrollo local

1. Instalar dependencias:

```bash
npm install
```

2. Levantar entorno de desarrollo:

```bash
npm run dev
```

3. Abrir en navegador:

```text
http://localhost:3000
```

## Producción

```bash
npm run build
npm run start
```

## Base de datos

- ORM: Prisma
- Motor: SQLite (`dev.db`)
- Modelo principal: `Transaction`

Migraciones y cliente:

```bash
npx prisma migrate dev --name init
npx prisma generate
```
