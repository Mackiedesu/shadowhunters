import React, { useState } from 'react';
import { Eye, EyeOff, Shield, Skull, Swords, Ban, Trophy } from 'lucide-react';
import { getFactionColor } from '../data/cards';
import { TRANSLATIONS, type Lang } from '../i18n/translations';
import { getCardDesc, getCharCardDesc } from '../i18n/cardTranslations';
import type { Faction, PlayerState } from '../types/game';

export interface RolePrediction {
  faction?: Faction;
}

interface Props {
  lang: Lang;
  player: PlayerState;
  isCurrentTurn: boolean;
  isPassAndPlay: boolean;
  isOnlineMe?: boolean;
  isOnlineMode?: boolean;
  isHighlighted?: boolean;
  viewerKnowsFaction?: string;
  prediction?: RolePrediction;
  dockSide?: 'left' | 'right' | 'top';
  onChangePrediction?: (pred: RolePrediction | null) => void;
  onZoomImage: (src: string, alt: string, description?: string) => void;
}

export const PlayerCard: React.FC<Props> = ({
  lang,
  player,
  isCurrentTurn,
  isPassAndPlay,
  isOnlineMe,
  isOnlineMode,
  isHighlighted,
  viewerKnowsFaction,
  prediction,
  onChangePrediction,
  onZoomImage,
}) => {
  const t = TRANSLATIONS[lang];
  const [peeking, setPeeking] = useState(false);
  const [roleMenuOpen, setRoleMenuOpen] = useState(false);
  const showIdentity =
    player.revealed ||
    !player.alive ||
    (isOnlineMode
      ? Boolean(isOnlineMe)
      : (!isPassAndPlay && player.isHuman) || (isPassAndPlay && isCurrentTurn && peeking));

  const hpPct = Math.min(100, Math.round((player.damage / player.character.maxHp) * 100));
  const factionColor = getFactionColor(player.character.faction);

  const showPredictDock =
    !isOnlineMe && !player.revealed && player.alive && Boolean(onChangePrediction);

  const toggleFactionGuess = (f: Faction) => {
    if (!onChangePrediction) return;
    if (prediction?.faction === f) {
      onChangePrediction(null);
    } else {
      onChangePrediction({ faction: f });
    }
    setRoleMenuOpen(false);
  };

  return (
    <div className={`player-card-wrapper ${roleMenuOpen ? 'role-menu-open' : ''}`}>
      <div
        className={`player-card ${isCurrentTurn ? 'active-turn' : ''} ${
          !player.alive ? 'dead-player' : ''
        } ${isHighlighted ? 'highlighted-seat' : ''} ${roleMenuOpen ? 'role-menu-open' : ''}`}
      >
      <div className="player-card-top">
        <div className="player-id-row">
          <span className="color-dot" style={{ backgroundColor: player.color }} />
          <span className="player-name">{player.name}</span>
          <span className="role-pill">{player.isHuman ? 'HUMAN' : 'BOT'}</span>
        </div>
        <div className="player-badges">
          {player.guardianAngelActive && (
            <span className="status-icon" title="Guardian Angel (Protected from attacks)">
              <Shield size={14} color="#4fc3f7" />
            </span>
          )}
          {player.ghostlyBarrierActive && (
            <span className="status-icon" title="Ghostly Barrier (Immune to all damage)">
              <Shield size={14} color="#ffd54f" />
            </span>
          )}
          {player.abilityVoided && (
            <span className="status-icon" title="Special Ability Voided by Ellen">
              <Ban size={14} color="#ef5350" />
            </span>
          )}
          {!player.alive && (
            <span className="status-icon" title="Dead">
              <Skull size={15} color="#ef5350" />
            </span>
          )}
          {!player.alive &&
            player.deathOrder === 1 &&
            (player.character.id === 'daniel' || player.character.id === 'catherine') && (
              <span
                className="status-icon"
                title={
                  lang === 'vi'
                    ? 'Đã đạt điều kiện thắng (Người chết đầu tiên)'
                    : 'Win Condition Fulfilled (First to die)'
                }
              >
                <Trophy size={14} color="#ffd54f" />
              </span>
            )}
        </div>
      </div>

      {/* HP Damage Track */}
      <div className="hp-track">
        <div className="hp-label">
          <span>{t.damage}</span>
          <span>
            {player.damage} / {showIdentity ? player.character.maxHp : '?'}
          </span>
        </div>
        <div className="hp-bar-bg">
          <div
            className="hp-bar-fill"
            style={{
              width: `${showIdentity ? hpPct : Math.min(100, player.damage * 8)}%`,
              backgroundColor: hpPct >= 75 ? '#e53935' : hpPct >= 45 ? '#fb8c00' : '#43a047',
            }}
          />
        </div>
      </div>

      {/* Physical Character Card (Front or Back) */}
      {showIdentity ? (() => {
        const charDesc = getCharCardDesc(player.character, lang);
        const zoomChar = () =>
          onZoomImage(
            `/assets/characters/${player.character.id}.webp`,
            player.character.name,
            charDesc
          );
        return (
          <div
            className="char-card-front char-card-compact"
            style={{ borderColor: factionColor, cursor: 'pointer' }}
            title={charDesc}
            onClick={zoomChar}
          >
            <img
              src={`/assets/characters/${player.character.id}.webp`}
              alt={player.character.name}
              className="char-card-photo"
              title={charDesc}
            />
            <div className="char-card-info-side">
              <strong style={{ color: factionColor }}>{player.character.name}</strong>
              <span
                className="faction-badge"
                style={{ borderColor: factionColor, color: factionColor }}
              >
                {player.character.faction} • {player.character.maxHp} HP
              </span>
              <small className="click-zoom-hint">{t.clickToZoom}</small>
            </div>
          </div>
        );
      })() : (
        <div className="char-card-back">
          <div className="char-back-inner">
            <span className="char-back-crest">⚔️</span>
            <span className="char-back-label">
              {viewerKnowsFaction ? `${t.known}: ${viewerKnowsFaction}` : t.secretIdentity}
            </span>
            {showPredictDock && (
              <div className="prediction-inline-dock">
                <button
                  type="button"
                  className={`role-trigger-btn ${
                    prediction?.faction ? `pred-${prediction.faction.toLowerCase()}` : ''
                  }`}
                  onClick={() => setRoleMenuOpen((v) => !v)}
                >
                  {prediction?.faction || 'Role'}
                </button>

                {roleMenuOpen && (
                  <div className="role-popup">
                    {(['Hunter', 'Shadow', 'Neutral'] as Faction[]).map((f) => {
                      const active = prediction?.faction === f;
                      return (
                        <button
                          type="button"
                          key={f}
                          className={`role-option pred-${f.toLowerCase()} ${active ? 'active' : ''}`}
                          onClick={() => toggleFactionGuess(f)}
                        >
                          {f}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            {isPassAndPlay && isCurrentTurn && player.isHuman && (
              <button
                type="button"
                className="peek-btn"
                onClick={() => setPeeking((v) => !v)}
              >
                {peeking ? <EyeOff size={13} /> : <Eye size={13} />} Peek
              </button>
            )}
          </div>
        </div>
      )}

      {isPassAndPlay && isCurrentTurn && player.isHuman && peeking && (
        <button
          type="button"
          className="peek-btn hide-btn"
          onClick={() => setPeeking(false)}
        >
          <EyeOff size={13} /> Hide Identity
        </button>
      )}

      {/* Equipment */}
      {player.equipment.length > 0 && (
        <div className="equip-list">
          {player.equipment.map((eq, idx) => {
            const desc = getCardDesc(eq.id, eq.description, lang);
            return (
              <button
                type="button"
                key={eq.uid || idx}
                className={`equip-chip ${eq.deck}`}
                title={desc}
                onClick={() =>
                  onZoomImage(`/assets/cards/${eq.id}.webp`, eq.name, desc)
                }
              >
                <Swords size={11} /> {eq.name}
              </button>
            );
          })}
        </div>
      )}
      </div>
    </div>
  );
};
