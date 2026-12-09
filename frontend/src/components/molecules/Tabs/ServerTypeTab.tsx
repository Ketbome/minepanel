import { FC, useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { HelpCircle, RefreshCw, Sparkles, Coffee, Smartphone } from 'lucide-react';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ServerConfig, ServerEdition, ServerType } from '@/lib/types/types';
import Image from 'next/image';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { useMinecraftVersions } from '@/lib/hooks/useMinecraftVersions';
import { getSuggestedJavaImage } from '@/lib/utils/java-image';
import { useCanChangeVersion } from '@/lib/hooks/useCanChangeVersion';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';

interface ServerTypeTabProps {
  dockerImageMode: "auto" | "manual" | null;
  setDockerImageMode: (mode: "auto" | "manual") => void;
  config: ServerConfig;
  updateConfig: <K extends keyof ServerConfig>(field: K, value: ServerConfig[K]) => void;
}

const OTHER_SERVER_TYPES: ServerType[] = ['NEOFORGE', 'CURSEFORGE', 'FTBA', 'MODRINTH', 'GTNH', 'SPIGOT', 'PAPER', 'BUKKIT', 'CUSTOM'];

// Tags the panel can pick on its own. Anything newer is still reachable through
// the custom option, so a future java tag does not need a release.
const KNOWN_JAVA_TAGS = ['latest', 'java8', 'java11', 'java17', 'java21'];
const CUSTOM_JAVA_TAG = '__custom__';

interface ServerTypeOptionProps {
  value: ServerType;
  id: string;
  icon: string;
  title: string;
  description: string;
  selected: boolean;
  accent?: 'emerald' | 'amber';
  badge?: string;
}

const ServerTypeOption: FC<ServerTypeOptionProps> = ({
  value,
  id,
  icon,
  title,
  description,
  selected,
  accent = 'emerald',
  badge,
}) => {
  const selectedClasses =
    accent === 'amber'
      ? 'bg-amber-600/10 border border-amber-600/30'
      : 'bg-emerald-600/10 border border-emerald-600/30';

  return (
    <label
      htmlFor={id}
      className={`flex items-start space-x-4 rounded-md p-4 cursor-pointer transition-transform duration-200 hover:scale-[1.01] ${selected ? selectedClasses : 'bg-gray-800/40 border border-gray-700/50 hover:bg-gray-800/60'}`}
    >
      <div className="relative flex items-center justify-center w-10 h-10 rounded-md bg-gray-800/70 border border-gray-700/50 shrink-0">
        <Image src={icon} alt={title} width={24} height={24} />
        {badge && (
          <div className="absolute -top-1 -right-1 bg-amber-500 text-black text-xs px-1 rounded text-[8px] font-bold">
            {badge}
          </div>
        )}
      </div>
      <div className="flex-1">
        <div className="flex items-center space-x-2">
          <RadioGroupItem
            value={value}
            id={id}
            className={accent === 'amber' ? 'border-amber-600/50' : 'border-emerald-600/50'}
          />
          <span className="text-base font-medium text-gray-100 font-minecraft">{title}</span>
        </div>
        <p className="text-sm text-gray-300 mt-1">{description}</p>
      </div>
    </label>
  );
};

export const ServerTypeTab: FC<ServerTypeTabProps> = ({ config, updateConfig, dockerImageMode, setDockerImageMode }) => {
  const { t } = useLanguage();
  const edition = config.edition ?? 'JAVA';
  const isJava = edition === 'JAVA';
  const isBedrock = edition === 'BEDROCK';
  const isModpack =
    config.serverType === 'AUTO_CURSEFORGE' ||
    config.serverType === 'CURSEFORGE' ||
    config.serverType === 'FTBA' ||
    config.serverType === 'MODRINTH' ||
    config.serverType === 'GTNH';

  const { versions, loading, latestRelease, refresh, getRecommended } = useMinecraftVersions({
    filterType: 'release',
    limit: 100,
  });

  const [showManualInput, setShowManualInput] = useState(false);
  const [customDockerImage, setCustomDockerImage] = useState(false);
  const canChangeVersion = useCanChangeVersion();
  const [serverTypeAccordion, setServerTypeAccordion] = useState<string | undefined>(
    OTHER_SERVER_TYPES.includes(config.serverType) ? 'others' : undefined,
  );

  const suggestedDockerImage = getSuggestedJavaImage(config.minecraftVersion);
  const dockerImageAuto = dockerImageMode
    ? dockerImageMode === 'auto'
    : !config.dockerImage || config.dockerImage === 'latest' || config.dockerImage === suggestedDockerImage;

  useEffect(() => {
    if (!canChangeVersion || !isJava || isModpack || !dockerImageAuto) return;
    if (config.dockerImage !== suggestedDockerImage) {
      updateConfig('dockerImage', suggestedDockerImage);
    }
  }, [canChangeVersion, isJava, isModpack, dockerImageAuto, suggestedDockerImage, config.dockerImage, updateConfig]);
  const showCustomDockerImage =
    customDockerImage || Boolean(config.dockerImage && !KNOWN_JAVA_TAGS.includes(config.dockerImage));
  const dockerImageSelectValue = showCustomDockerImage ? CUSTOM_JAVA_TAG : config.dockerImage || 'latest';
  const recommendedVersions = getRecommended();

  const filteredRecommendedVersions = recommendedVersions.filter((v) => v.id !== latestRelease);

  const recommendedIds = new Set(recommendedVersions.map((v) => v.id));
  const otherVersions = versions.filter((v) => v.id !== latestRelease && !recommendedIds.has(v.id));

  useEffect(() => {
    if (OTHER_SERVER_TYPES.includes(config.serverType)) {
      setServerTypeAccordion('others');
    }
  }, [config.serverType]);

  const handleServerTypeChange = (newType: ServerType) => {
    updateConfig('serverType', newType);

    if (newType === 'GTNH') {
      updateConfig('minecraftVersion', '1.7.10');
      updateConfig('levelType', 'rwg');
      updateConfig('difficulty', 'hard');
      updateConfig('allowFlight', true);
      updateConfig('commandBlock', true);
      updateConfig('gtnhPackVersion', config.gtnhPackVersion || '2.8.1');
      updateConfig('gtnhDeleteBackups', config.gtnhDeleteBackups ?? false);
      updateConfig('skipGtnhUpdateCheck', config.skipGtnhUpdateCheck ?? false);

      if (
        !config.motd ||
        config.motd === 'A Minecraft server' ||
        config.motd === 'An incredible Minecraft server' ||
        config.motd.startsWith('Greg Tech New Horizon')
      ) {
        updateConfig('motd', `Greg Tech New Horizon ${config.gtnhPackVersion || '2.8.1'}`);
      }
    }
  };

  const handleEditionChange = (newEdition: ServerEdition) => {
    // Don't allow edition change if server already exists
    if (config.serverExists) return;

    updateConfig('edition', newEdition);
    // Reset server type to VANILLA when switching to Bedrock
    if (newEdition === 'BEDROCK' && config.serverType !== 'VANILLA') {
      updateConfig('serverType', 'VANILLA');
    }
    // Reset port and other settings to appropriate defaults
    if (newEdition === 'BEDROCK') {
      updateConfig('port', '19132');
      updateConfig('enableRcon', false);
      updateConfig('levelType', 'minecraft:default');
      updateConfig('minecraftVersion', 'LATEST');
    } else {
      updateConfig('port', '25565');
      updateConfig('enableRcon', true);
    }
  };

  return (
    <Card className="bg-gray-900/60 border-gray-700/50 shadow-lg">
      <CardHeader className="pb-3">
        <CardTitle className="text-xl text-emerald-400 font-minecraft flex items-center gap-2">
          <Image
            src="/images/server-icon.png"
            alt="Server Type"
            width={24}
            height={24}
            className="opacity-90"
          />
          {t('serverType')}
        </CardTitle>
        <CardDescription className="text-gray-300">{t('serverTypeDescription')}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        {/* Edition Selector */}
        <div className={`space-y-3 p-4 rounded-md border-2 ${config.serverExists ? 'bg-gray-800/30 border-gray-600/30' : 'bg-blue-900/10 border-blue-500/30'}`}>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <Label className={`font-minecraft text-sm flex items-center gap-2 ${config.serverExists ? 'text-gray-400' : 'text-blue-400'}`}>
              <Image src="/images/grass.webp" alt="Edition" width={16} height={16} />
              {t('serverEdition')}
            </Label>
            {config.serverExists && (
              <span className="text-xs text-gray-500 italic">{t('editionLocked')}</span>
            )}
          </div>
          <RadioGroup
            value={edition}
            onValueChange={(value) => handleEditionChange(value as ServerEdition)}
            className="grid grid-cols-1 sm:grid-cols-2 gap-4"
            disabled={config.serverExists}
          >
            <div
              className={`flex items-center space-x-3 rounded-md p-3 transition-all ${config.serverExists ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'} ${edition === 'JAVA' ? 'bg-emerald-600/20 border border-emerald-600/50' : 'bg-gray-800/40 border border-gray-700/50 hover:bg-gray-800/60'}`}
            >
              <RadioGroupItem value="JAVA" id="java-edition" className="border-emerald-600/50" disabled={config.serverExists} />
              <Label htmlFor="java-edition" className={`flex items-center gap-2 ${config.serverExists ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                <Coffee className="h-5 w-5 text-orange-400" />
                <div>
                  <span className="text-gray-100 font-minecraft">Java Edition</span>
                  <p className="text-xs text-gray-400">{t('javaEditionDesc')}</p>
                </div>
              </Label>
            </div>
            <div
              className={`flex items-center space-x-3 rounded-md p-3 transition-all ${config.serverExists ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'} ${edition === 'BEDROCK' ? 'bg-emerald-600/20 border border-emerald-600/50' : 'bg-gray-800/40 border border-gray-700/50 hover:bg-gray-800/60'}`}
            >
              <RadioGroupItem
                value="BEDROCK"
                id="bedrock-edition"
                className="border-emerald-600/50"
                disabled={config.serverExists}
              />
              <Label htmlFor="bedrock-edition" className={`flex items-center gap-2 ${config.serverExists ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                <Smartphone className="h-5 w-5 text-green-400" />
                <div>
                  <span className="text-gray-100 font-minecraft">Bedrock Edition</span>
                  <p className="text-xs text-gray-400">{t('bedrockEditionDesc')}</p>
                </div>
              </Label>
            </div>
          </RadioGroup>
        </div>

        {/* Java Version Selector */}
        {!isModpack && isJava && (
          <div className="space-y-3 p-4 rounded-md bg-emerald-900/10 border-2 border-emerald-500/30">
            <div className="flex items-center justify-between">
              <Label
                htmlFor="minecraftVersion"
                className="text-emerald-400 font-minecraft text-sm flex items-center gap-2"
              >
                <Image src="/images/diamond.webp" alt="Versión" width={16} height={16} />
                {t('minecraftVersion')}
              </Label>
              <div className="flex items-center gap-2">
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 p-0 bg-transparent hover:bg-emerald-700/30"
                        onClick={() => refresh()}
                        disabled={loading}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 text-emerald-400 ${loading ? 'animate-spin' : ''}`}
                        />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent className="bg-gray-800 border-gray-700 text-gray-200">
                      <p>{t('updateVersions')}</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 text-xs bg-transparent hover:bg-emerald-700/30 text-emerald-400"
                  onClick={() => setShowManualInput(!showManualInput)}
                >
                  {showManualInput ? '← ' + t('list') : t('manual')}
                </Button>
              </div>
            </div>

            {showManualInput ? (
              <Input
                id="minecraftVersion"
                value={config.minecraftVersion}
                onChange={(e) => updateConfig('minecraftVersion', e.target.value)}
                placeholder="1.20.4"
                disabled={!canChangeVersion}
                className="bg-gray-800/70 border-gray-700/50 focus:border-emerald-500/50 focus:ring-emerald-500/30 text-white disabled:opacity-70"
              />
            ) : (
              <Select
                value={config.minecraftVersion}
                onValueChange={(value) => updateConfig('minecraftVersion', value)}
                disabled={loading || !canChangeVersion}
              >
                <SelectTrigger className="bg-gray-800/70 border-gray-700/50 focus:border-emerald-500/50 focus:ring-emerald-500/30 text-white">
                  <SelectValue placeholder={loading ? t('loadingVersions') : t('selectVersion')} />
                </SelectTrigger>
                <SelectContent className="bg-gray-800 border-gray-700 max-h-[300px]">
                  <SelectItem
                    value="latest"
                    className="text-white hover:bg-gray-700 focus:bg-gray-700"
                  >
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-3.5 w-3.5 text-yellow-400" />
                      <span>latest{latestRelease ? ` (${latestRelease})` : ''}</span>
                      <Badge className="bg-yellow-500/20 text-yellow-400 text-xs border-yellow-500/30">
                        {t('latest')}
                      </Badge>
                    </div>
                  </SelectItem>
                  <div className="h-px bg-gray-700 my-1" />
                  {latestRelease && (
                    <>
                      <SelectItem
                        value={latestRelease}
                        className="text-white hover:bg-gray-700 focus:bg-gray-700"
                      >
                        <div className="flex items-center gap-2">
                          <Sparkles className="h-3.5 w-3.5 text-yellow-400" />
                          <span>{latestRelease}</span>
                          <Badge className="bg-yellow-500/20 text-yellow-400 text-xs border-yellow-500/30">
                            {t('latest')}
                          </Badge>
                        </div>
                      </SelectItem>
                      <div className="h-px bg-gray-700 my-1" />
                    </>
                  )}

                  {filteredRecommendedVersions.length > 0 && (
                    <>
                      <div className="px-2 py-1.5 text-xs font-semibold text-gray-400">
                        {t('recommended')}
                      </div>
                      {filteredRecommendedVersions.map((version) => (
                        <SelectItem
                          key={`recommended-${version.id}`}
                          value={version.id}
                          className="text-white hover:bg-gray-700 focus:bg-gray-700"
                        >
                          <div className="flex items-center gap-2">
                            <span>{version.id}</span>
                            <Badge className="bg-emerald-500/20 text-emerald-400 text-xs border-emerald-500/30">
                              {t('popular')}
                            </Badge>
                          </div>
                        </SelectItem>
                      ))}
                      <div className="h-px bg-gray-700 my-1" />
                    </>
                  )}

                  <div className="px-2 py-1.5 text-xs font-semibold text-gray-400">
                    {t('allVersions')}
                  </div>
                  {otherVersions.map((version) => (
                    <SelectItem
                      key={version.id}
                      value={version.id}
                      className="text-white hover:bg-gray-700 focus:bg-gray-700"
                    >
                      {version.id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <p className="text-xs text-gray-400">{t('minecraftVersionDesc')}</p>
            {!canChangeVersion && <p className="text-xs text-amber-300">{t('changeServerVersionDenied')}</p>}
            {!loading && versions.length > 0 && (
              <div className="flex items-center gap-2 text-xs text-emerald-400/70">
                <div className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>
                  {versions.length} {t('versionsAvailable')}
                </span>
              </div>
            )}
          </div>
        )}

        {/* The pack pins the version, so the selector above is hidden for modpacks.
            Say why instead of leaving a gap. */}
        {isModpack && isJava && (
          <div className="space-y-2 p-4 rounded-md bg-blue-900/30 border border-blue-700/30">
            <div className="flex items-center gap-2">
              <Image
                src="/images/enchanted-book.webp"
                alt="Info"
                width={20}
                height={20}
                className="opacity-90"
              />
              <div>
                <p className="text-sm font-medium text-blue-300 font-minecraft">
                  {t('minecraftVersion')}
                </p>
                <p className="text-xs text-blue-200/80 mt-1">{t('curseforgeVersionAuto')}</p>
              </div>
            </div>
          </div>
        )}

        {/* Bedrock Version Selector */}
        {isBedrock && (
          <div className="space-y-3 p-4 rounded-md bg-green-900/10 border-2 border-green-500/30">
            <Label
              htmlFor="bedrockVersion"
              className="text-green-400 font-minecraft text-sm flex items-center gap-2"
            >
              <Image src="/images/diamond.webp" alt="Version" width={16} height={16} />
              {t('bedrockVersion')}
            </Label>
            <Select
              value={config.minecraftVersion || 'LATEST'}
              onValueChange={(value) => updateConfig('minecraftVersion', value)}
              disabled={!canChangeVersion}
            >
              <SelectTrigger className="bg-gray-800/70 border-gray-700/50 focus:border-green-500/50 focus:ring-green-500/30 text-white">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-gray-800 border-gray-700">
                <SelectItem
                  value="LATEST"
                  className="text-white hover:bg-gray-700 focus:bg-gray-700"
                >
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 text-yellow-400" />
                    <span>LATEST</span>
                    <Badge className="bg-yellow-500/20 text-yellow-400 text-xs border-yellow-500/30">
                      {t('autoUpdate')}
                    </Badge>
                  </div>
                </SelectItem>
                <SelectItem
                  value="PREVIEW"
                  className="text-white hover:bg-gray-700 focus:bg-gray-700"
                >
                  <div className="flex items-center gap-2">
                    <span>PREVIEW</span>
                    <Badge className="bg-purple-500/20 text-purple-400 text-xs border-purple-500/30">
                      {t('preview')}
                    </Badge>
                  </div>
                </SelectItem>
                <SelectItem
                  value="PREVIOUS"
                  className="text-white hover:bg-gray-700 focus:bg-gray-700"
                >
                  PREVIOUS
                </SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-gray-400">{t('bedrockVersionDesc')}</p>
            {!canChangeVersion && <p className="text-xs text-amber-300">{t('changeServerVersionDenied')}</p>}
          </div>
        )}

        {/* Docker Image Tag - Only for Java Edition */}
        {isJava && (
          <div className="space-y-2 p-4 rounded-md bg-gray-800/50 border border-gray-700/50">
            <div className="flex items-center justify-between">
              <Label
                htmlFor="dockerImage"
                className="text-gray-200 font-minecraft text-sm flex items-center gap-2"
              >
                <Image src="/images/barrier.webp" alt="Docker" width={16} height={16} />
                {t('dockerImage')}
              </Label>
              <div className="flex items-center gap-2">
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 p-0 bg-transparent hover:bg-gray-700/50"
                      >
                        <HelpCircle className="h-4 w-4 text-gray-400" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent className="bg-gray-800 border-gray-700 text-gray-200">
                      <p>{t('dockerImageDesc')}</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                {!isModpack && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 text-xs bg-transparent hover:bg-gray-700/50 text-gray-300"
                    onClick={() => setDockerImageMode(dockerImageAuto ? 'manual' : 'auto')}
                  >
                    {dockerImageAuto ? t('manual') : t('dockerImageAuto')}
                  </Button>
                )}
              </div>
            </div>
            <Select
              value={dockerImageSelectValue}
              disabled={(!isModpack && dockerImageAuto) || !canChangeVersion}
              onValueChange={(value) => {
                if (value === CUSTOM_JAVA_TAG) {
                  setCustomDockerImage(true);
                  return;
                }
                setCustomDockerImage(false);
                updateConfig('dockerImage', value);
              }}
            >
              <SelectTrigger
                id="dockerImage"
                className="bg-gray-800/70 text-gray-200 border-gray-700/50 focus:border-emerald-500/50 focus:ring-emerald-500/30 disabled:opacity-70"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-gray-800 border-gray-700 text-gray-200">
                {KNOWN_JAVA_TAGS.map((tag) => (
                  <SelectItem key={tag} value={tag}>
                    {tag}
                  </SelectItem>
                ))}
                <SelectItem value={CUSTOM_JAVA_TAG}>{t('dockerImageCustom')}</SelectItem>
              </SelectContent>
            </Select>
            {showCustomDockerImage && (
              <Input
                value={config.dockerImage}
                onChange={(e) => updateConfig('dockerImage', e.target.value)}
                placeholder="java25"
                disabled={(!isModpack && dockerImageAuto) || !canChangeVersion}
                className="bg-gray-800/70 text-gray-200 border-gray-700/50 focus:border-emerald-500/50 focus:ring-emerald-500/30 disabled:opacity-70"
              />
            )}
            <div className="space-y-1">
              <p className="text-xs text-gray-400">
                {!isModpack && dockerImageAuto ? t('dockerImageAutoHint') : t('dockerImageHelp')}
              </p>
              {!canChangeVersion && <p className="text-xs text-amber-300">{t('changeServerVersionDenied')}</p>}
              <div className="flex items-center gap-2 p-2 bg-blue-900/30 border border-blue-700/50 rounded">
                <div className="shrink-0">
                  <svg className="h-4 w-4 text-blue-400" fill="currentColor" viewBox="0 0 20 20">
                    <path
                      fillRule="evenodd"
                      d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
                      clipRule="evenodd"
                    />
                  </svg>
                </div>
                <div className="text-xs text-blue-300">
                  <span>{t('dockerImageHelpTags')}: </span>
                  <a
                    href="https://docker-minecraft-server.readthedocs.io/en/latest/versions/java/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-400 hover:text-blue-300 underline"
                  >
                    {t('dockerImageHelpDocumentation')}
                  </a>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Server Type Selector - Only for Java Edition */}
        {isJava && (
          <div className="border-t border-gray-700/50 pt-4">
            <h3 className="text-sm font-minecraft text-gray-300 mb-4">{t('selectType')}</h3>
            <RadioGroup
              value={config.serverType}
              onValueChange={(value: ServerType) => handleServerTypeChange(value)}
              className="space-y-4"
            >
              <ServerTypeOption
                value="VANILLA"
                id="vanilla"
                icon="/images/grass.webp"
                title="Vanilla"
                description={t('serverVanilla')}
                selected={config.serverType === 'VANILLA'}
              />

              <ServerTypeOption
                value="FORGE"
                id="forge"
                icon="/images/anvil.webp"
                title="Forge"
                description={t('serverForge')}
                selected={config.serverType === 'FORGE'}
              />

              <ServerTypeOption
                value="FABRIC"
                id="fabric"
                icon="/images/crafting-table.webp"
                title="Fabric"
                description={t('serverFabric')}
                selected={config.serverType === 'FABRIC'}
              />

              <ServerTypeOption
                value="AUTO_CURSEFORGE"
                id="curseforge"
                icon="/images/enchanted-book.webp"
                title="CurseForge Modpack"
                description={t('serverCurseForge')}
                selected={config.serverType === 'AUTO_CURSEFORGE'}
              />

              <Accordion
                type="single"
                collapsible
                value={serverTypeAccordion}
                onValueChange={setServerTypeAccordion}
                className="w-full rounded-md border border-gray-700/50 bg-gray-800/30"
              >
                <AccordionItem value="others" className="border-b-0">
                  <AccordionTrigger className="px-4 py-3 text-sm font-minecraft text-gray-200 hover:bg-gray-700/30">
                    {t('serverTypeOthers')}
                  </AccordionTrigger>
                  <AccordionContent className="space-y-4 px-4 pb-4 pt-1">
                    <ServerTypeOption
                      value="NEOFORGE"
                      id="neoforge"
                      icon="/images/neoforged.png"
                      title="Neoforge"
                      description={t('serverNeoforge')}
                      selected={config.serverType === 'NEOFORGE'}
                    />

                    <ServerTypeOption
                      value="CURSEFORGE"
                      id="curseforge-manual"
                      icon="/images/book.webp"
                      title="CurseForge Manual (Deprecated)"
                      description={t('serverCurseForgeManual')}
                      selected={config.serverType === 'CURSEFORGE'}
                      accent="amber"
                      badge="LEGACY"
                    />

                    <ServerTypeOption
                      value="MODRINTH"
                      id="modrinth"
                      icon="/images/modrinth.svg"
                      title="Modrinth Modpack"
                      description={t('serverModrinth')}
                      selected={config.serverType === 'MODRINTH'}
                    />

                    <ServerTypeOption
                      value="GTNH"
                      id="gtnh"
                      icon="/images/anvil.webp"
                      title="GT New Horizons"
                      description={t('serverGtnh')}
                      selected={config.serverType === 'GTNH'}
                      accent="amber"
                    />

                    <ServerTypeOption
                      value="FTBA"
                      id="ftba"
                      icon="/images/chest.webp"
                      title="Feed The Beast"
                      description={t('serverFtba')}
                      selected={config.serverType === 'FTBA'}
                      accent="amber"
                    />

                    <ServerTypeOption
                      value="SPIGOT"
                      id="spigot"
                      icon="/images/redstone.webp"
                      title="Spigot"
                      description={t('serverSpigot')}
                      selected={config.serverType === 'SPIGOT'}
                    />

                    <ServerTypeOption
                      value="PAPER"
                      id="paper"
                      icon="/images/paper.webp"
                      title="Paper"
                      description={t('serverPaper')}
                      selected={config.serverType === 'PAPER'}
                    />

                    <ServerTypeOption
                      value="BUKKIT"
                      id="bukkit"
                      icon="/images/emerald.webp"
                      title="Bukkit"
                      description={t('serverBukkit')}
                      selected={config.serverType === 'BUKKIT'}
                    />

                    <ServerTypeOption
                      value="CUSTOM"
                      id="custom-jar"
                      icon="/images/command-block.webp"
                      title="Custom JAR"
                      description={t('serverCustom')}
                      selected={config.serverType === 'CUSTOM'}
                      accent="amber"
                    />
                  </AccordionContent>
                </AccordionItem>
              </Accordion>
            </RadioGroup>

            {config.serverType === 'CUSTOM' && (
              <div className="mt-4 space-y-2">
                <Label htmlFor="customServer" className="text-gray-200 font-minecraft text-sm">
                  {t('customServerJar')}
                </Label>
                <Input
                  id="customServer"
                  value={config.customServer || ''}
                  onChange={(e) => updateConfig('customServer', e.target.value)}
                  placeholder="thermos.jar"
                  className="bg-gray-800/70 text-gray-200 border-gray-700/50 focus:border-emerald-500/50 font-mono text-sm"
                />
                <p className="text-xs text-gray-400">{t('customServerJarDesc')}</p>
              </div>
            )}
          </div>
        )}

        {/* Bedrock Info */}
        {isBedrock && (
          <div className="p-4 rounded-md bg-green-900/10 border border-green-500/30">
            <div className="flex items-start gap-3">
              <Smartphone className="h-5 w-5 text-green-400 mt-0.5" />
              <div>
                <h4 className="text-green-400 font-minecraft text-sm">{t('bedrockInfo')}</h4>
                <p className="text-xs text-gray-400 mt-1">{t('bedrockInfoDesc')}</p>
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
};
