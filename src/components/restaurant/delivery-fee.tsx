import { useState } from 'react';
import { Bike, LoaderCircle, MapPin } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { deliveryFeeForKm } from '@/lib/orders';
import { deliveryFeePerKm, formatPrice, restaurantLocation } from '@/lib/restaurant-data';

export type FeeResult = {
  cep: string;
  rua: string;
  numero: string;
  complemento: string;
  bairro: string;
  cidade: string;
  km: number;
  taxa: number;
  latitude: number;
  longitude: number;
};

const onlyDigits = (value: string) => value.replace(/\D/g, '');
const maskCep = (value: string) => {
  const digits = onlyDigits(value).slice(0, 8);
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;
};

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const rad = (n: number) => (n * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(x));
}

async function distanceKm(lat: number, lng: number): Promise<number> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const response = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${restaurantLocation.lng},${restaurantLocation.lat};${lng},${lat}?overview=false`,
      { signal: controller.signal }
    );
    clearTimeout(timeout);
    if (response.ok) {
      const data = await response.json();
      const meters = data?.routes?.[0]?.distance;
      if (data?.code === 'Ok' && typeof meters === 'number' && Number.isFinite(meters) && meters > 0) {
        return Math.round((meters / 1000) * 10) / 10;
      }
    }
  } catch {
    // Fallback se o roteador OSRM demorar ou estiver fora do ar
  }

  // Fallback seguro: distância em linha reta * fator de trajeto viário urbano (1.35x)
  const straight = haversineKm(restaurantLocation.lat, restaurantLocation.lng, lat, lng);
  return Math.max(0.5, Math.round(straight * 1.35 * 10) / 10);
}

async function geocodeQuery(q: string): Promise<{ lat: number; lng: number } | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const r = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&q=${encodeURIComponent(q)}`,
      { signal: controller.signal, headers: { Accept: 'application/json' } }
    );
    clearTimeout(timeout);
    if (!r.ok) return null;
    const geo = await r.json();
    if (!Array.isArray(geo) || !geo.length) return null;
    const lat = Number(geo[0].lat);
    const lng = Number(geo[0].lon);
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  } catch {
    return null;
  }
}

async function geocodeStructured(street: string, city: string, state?: string): Promise<{ lat: number; lng: number } | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const params = new URLSearchParams({
      format: 'json',
      limit: '1',
      countrycodes: 'br',
      street,
      city,
    });
    if (state) params.set('state', state);
    const r = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timeout);
    if (!r.ok) return null;
    const geo = await r.json();
    if (!Array.isArray(geo) || !geo.length) return null;
    const lat = Number(geo[0].lat);
    const lng = Number(geo[0].lon);
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  } catch {
    return null;
  }
}

type CepInfo = { rua: string; bairro: string; cidade: string; uf: string };

export function DeliveryFee({
  onResult,
  compact,
}: {
  onResult?: (result: FeeResult | null) => void;
  compact?: boolean;
} = {}) {
  const [cep, setCep] = useState('');
  const [info, setInfo] = useState<CepInfo | null>(null);
  const [rua, setRua] = useState('');
  const [numero, setNumero] = useState('');
  const [complemento, setComplemento] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FeeResult | null>(null);

  const clear = () => {
    setResult(null);
    onResult?.(null);
  };

  const lookupCep = async (masked: string) => {
    const digits = onlyDigits(masked);
    setInfo(null);
    if (digits.length !== 8) return;
    try {
      // 1. ViaCEP
      const viaCep = await fetch(`https://viacep.com.br/ws/${digits}/json/`)
        .then((r) => r.json())
        .catch(() => null);
      if (viaCep && !viaCep.erro && (viaCep.localidade || viaCep.logradouro)) {
        setError(null);
        setInfo({
          rua: viaCep.logradouro || '',
          bairro: viaCep.bairro || viaCep.localidade || '',
          cidade: viaCep.localidade || 'Belo Horizonte',
          uf: viaCep.uf || 'MG',
        });
        if (viaCep.logradouro) setRua(viaCep.logradouro);
        return;
      }

      // 2. Fallback OpenCEP
      const openCep = await fetch(`https://opencep.com/v1/${digits}`)
        .then((r) => r.json())
        .catch(() => null);
      if (openCep && !openCep.erro && (openCep.localidade || openCep.logradouro)) {
        setError(null);
        setInfo({
          rua: openCep.logradouro || '',
          bairro: openCep.bairro || openCep.localidade || '',
          cidade: openCep.localidade || 'Belo Horizonte',
          uf: openCep.uf || 'MG',
        });
        if (openCep.logradouro) setRua(openCep.logradouro);
        return;
      }

      // 3. Fallback BrasilAPI
      const brasilApi = await fetch(`https://brasilapi.com.br/api/cep/v1/${digits}`)
        .then((r) => r.json())
        .catch(() => null);
      if (brasilApi && (brasilApi.city || brasilApi.street)) {
        setError(null);
        setInfo({
          rua: brasilApi.street || '',
          bairro: brasilApi.neighborhood || brasilApi.city || '',
          cidade: brasilApi.city || 'Belo Horizonte',
          uf: brasilApi.state || 'MG',
        });
        if (brasilApi.street) setRua(brasilApi.street);
        return;
      }

      setError('CEP não encontrado. Digite a rua e o número manualmente.');
    } catch {
      setError('Não conseguimos buscar esse CEP agora. Você pode preencher rua e número.');
    }
  };

  const calculate = async () => {
    setError(null);
    clear();
    const digits = onlyDigits(cep);
    if (digits.length !== 8) return setError('Digite o CEP completo, com os 8 números.');
    if (!rua.trim() || !numero.trim()) return setError('Coloque a rua e o número pra calcular os km certinhos.');
    setLoading(true);
    try {
      const targetInfo = info ?? {
        rua: rua.trim(),
        bairro: '',
        cidade: 'Belo Horizonte',
        uf: 'MG',
      };

      const cleanBairro = (targetInfo.bairro || '')
        .replace(/\(.*?\)/g, '')
        .replace(/[-/].*$/, '')
        .trim();

      const street = rua.trim();
      const num = numero.trim();
      const city = targetInfo.cidade || 'Belo Horizonte';
      const state = targetInfo.uf || 'MG';
      const cepFmt = digits.length === 8 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : '';

      const candidates: string[] = [
        // 1. Rua + número + bairro limpo + cidade + UF
        cleanBairro ? `${street}, ${num}, ${cleanBairro}, ${city}, ${state}, Brasil` : '',
        // 2. Rua + número + cidade + UF
        `${street}, ${num}, ${city}, ${state}, Brasil`,
        // 3. Rua + bairro limpo + cidade + UF
        cleanBairro ? `${street}, ${cleanBairro}, ${city}, ${state}, Brasil` : '',
        // 4. Rua + cidade + UF
        `${street}, ${city}, ${state}, Brasil`,
        // 5. Rua + CEP formatado + cidade
        cepFmt ? `${street}, ${cepFmt}, ${city}, Brasil` : '',
        // 6. Centro do bairro (para ruas novas ou sem mapeamento exato no OSM)
        cleanBairro ? `${cleanBairro}, ${city}, ${state}, Brasil` : '',
      ].filter(Boolean);

      let point: { lat: number; lng: number } | null = null;
      for (const q of candidates) {
        point = await geocodeQuery(q);
        if (point) break;
      }

      if (!point) {
        point =
          (await geocodeStructured(`${num} ${street}`, city, state)) ??
          (await geocodeStructured(street, city, state));
      }

      if (!point) throw new Error('endereco-nao-localizado');

      const km = await distanceKm(point.lat, point.lng);
      const next: FeeResult = {
        cep: digits,
        rua: street,
        numero: num,
        complemento: complemento.trim(),
        bairro: targetInfo.bairro || cleanBairro || 'Belo Horizonte',
        cidade: city,
        km,
        taxa: deliveryFeeForKm(km),
        latitude: point.lat,
        longitude: point.lng,
      };
      setResult(next);
      onResult?.(next);
    } catch {
      setError(
        'Não conseguimos localizar o endereço e traçar a rota do motoboy com segurança. Confira rua, número e CEP e tente novamente.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={compact ? 'space-y-3' : 'space-y-3 rounded-3xl bg-card p-5 shadow-card'}>
      {!compact && (
        <h3 className="flex items-center gap-2 text-lg font-bold">
          <Bike className="size-5 text-primary" /> Taxa de entrega · {formatPrice(deliveryFeePerKm)} por km
        </h3>
      )}
      <p className="text-sm text-muted-foreground">
        Digite o CEP e o número: a taxa do motoboy sai na hora, dentro do Primeiro de Maio não cobra km; fora,{' '}
        {formatPrice(deliveryFeePerKm)} por km depois do bairro.
      </p>
      <div className="grid grid-cols-6 gap-2">
        <input
          className="da-field col-span-6 sm:col-span-2"
          value={cep}
          onChange={(event) => {
            const v = maskCep(event.target.value);
            setCep(v);
            clear();
            void lookupCep(v);
          }}
          inputMode="numeric"
          autoComplete="postal-code"
          placeholder="CEP 00000-000"
          aria-label="CEP"
        />
        <input
          className="da-field col-span-4 sm:col-span-3"
          value={rua}
          onChange={(event) => {
            setRua(event.target.value);
            clear();
          }}
          autoComplete="address-line1"
          placeholder="Rua"
          aria-label="Rua"
          maxLength={120}
        />
        <input
          className="da-field col-span-2 sm:col-span-1"
          value={numero}
          onChange={(event) => {
            setNumero(event.target.value);
            clear();
          }}
          placeholder="Nº"
          aria-label="Número"
          maxLength={10}
        />
        <input
          className="da-field col-span-6"
          value={complemento}
          onChange={(event) => {
            setComplemento(event.target.value);
            onResult && result && onResult({ ...result, complemento: event.target.value.trim() });
          }}
          autoComplete="address-line2"
          placeholder="Complemento (apto, bloco...)"
          aria-label="Complemento"
          maxLength={80}
        />
      </div>
      {info && !result && (
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <MapPin size={14} /> {info.bairro}, {info.cidade}
        </p>
      )}
      <Button
        variant="ctaOutline"
        size="xl"
        className="w-full"
        type="button"
        onClick={() => void calculate()}
        disabled={loading}
      >
        {loading ? <LoaderCircle className="animate-spin" aria-hidden /> : <Bike />}{' '}
        {result ? 'Recalcular entrega' : 'Calcular entrega'}
      </Button>
      {error && (
        <p className="rounded-xl bg-accent px-3 py-2 text-sm font-medium text-primary" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="flex items-start gap-3 rounded-2xl bg-success-surface p-3" role="status">
          <MapPin className="mt-0.5 size-5 shrink-0 text-success" />
          <div className="text-sm">
            <p className="font-semibold">
              {result.rua}, {result.numero} · {result.bairro}
            </p>
            <p className="text-muted-foreground">
              ~{result.km < 1 ? 'menos de 1' : (Math.round(result.km * 10) / 10).toLocaleString('pt-BR')} km da
              cozinha · entrega <strong className="text-foreground">{formatPrice(result.taxa)}</strong>
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
