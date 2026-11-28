import { CanActivate, Injectable } from '@nestjs/common';

// Ponto de extensão da autenticação. Hoje não faz nada (decisão documentada no ARCHITECTURE.md).
// No futuro: validaria o token JWT emitido por um Identity Provider externo (ex.: Keycloak).
@Injectable()
export class NoopAuthGuard implements CanActivate {
  canActivate(): boolean {
    return true;
  }
}