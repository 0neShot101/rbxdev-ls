/**
 * Game Tree Data Provider
 * Provides a VS Code TreeView showing the live Roblox game hierarchy
 */

import * as path from 'path';

import { DataTransferItem, EventEmitter, TreeItem, TreeItemCollapsibleState, Uri } from 'vscode';

import { isPathList } from '#extension/utils/guards';

import type { CancellationToken, DataTransfer, Event, TreeDataProvider, TreeDragAndDropController } from 'vscode';
import type {
  CachedChildren,
  GameTreeItem,
  IconRule,
  GameTreeNode,
  ReparentCallback,
  RequestChildrenCallback,
  SearchOptions,
} from '@typings/gameTree';

/** MIME type for game tree drag and drop */
const GAME_TREE_MIME_TYPE = 'application/vnd.code.tree.rbxdev-gametree';

/** Class names rendered and context-keyed as scripts in the tree. */
const SCRIPT_CLASSES = { 'Script': true, 'LocalScript': true, 'ModuleScript': true } satisfies Record<string, true>;

/** Map of class names to icon file names */
const CLASS_ICON_MAP = new Map(
  Object.entries({
    'Script': 'script',
    'LocalScript': 'localscript',
    'ModuleScript': 'modulescript',

    'Folder': 'folder',
    'Model': 'model',
    'Configuration': 'configuration',
    'Actor': 'model',

    'Part': 'part',
    'MeshPart': 'meshpart',
    'UnionOperation': 'union',
    'NegateOperation': 'negate',
    'WedgePart': 'wedgepart',
    'CornerWedgePart': 'cornerpart',
    'SpawnLocation': 'spawnlocation',
    'Seat': 'seat',
    'VehicleSeat': 'vehicleseat',
    'TrussPart': 'trusspart',
    'SkateboardPlatform': 'part',

    'Workspace': 'workspace',
    'Terrain': 'workspace',
    'Camera': 'camera',
    'Players': 'players',
    'ReplicatedStorage': 'storage',
    'ReplicatedFirst': 'storage',
    'ServerStorage': 'storage',
    'ServerScriptService': 'storage',
    'StarterGui': 'screengui',
    'StarterPack': 'folder',
    'StarterPlayer': 'players',
    'StarterPlayerScripts': 'folder',
    'StarterCharacterScripts': 'folder',
    'Lighting': 'lighting',
    'SoundService': 'sound',
    'Teams': 'players',

    'RunService': 'clock',
    'TweenService': 'clock',
    'Debris': 'clock',

    'HttpService': 'network',
    'HttpRbxApiService': 'network',
    'MarketplaceService': 'network',
    'TeleportService': 'globe',
    'MessagingService': 'network',
    'DataStoreService': 'database',
    'MemoryStoreService': 'database',

    'Chat': 'chat',
    'TextChatService': 'chat',
    'SocialService': 'chat',
    'FriendService': 'chat',
    'GroupService': 'chat',

    'UserInputService': 'gamepad',
    'ContextActionService': 'gamepad',
    'VRService': 'gamepad',
    'HapticService': 'gamepad',
    'GamepadService': 'gamepad',
    'VirtualInputManager': 'gamepad',
    'ControllerService': 'gamepad',
    'TextBoxService': 'textlabel',

    'PolicyService': 'shield',
    'PermissionsService': 'shield',
    'UGCValidationService': 'shield',

    'LocalizationService': 'globe',
    'TextService': 'globe',

    'ContentProvider': 'database',
    'MeshContentProvider': 'database',
    'SolidModelContentProvider': 'database',
    'HSRDataContentProvider': 'database',
    'KeyframeSequenceProvider': 'database',
    'AnimationClipProvider': 'database',
    'AssetService': 'database',
    'InsertService': 'database',

    'BadgeService': 'badge',
    'GamePassService': 'badge',
    'PointsService': 'badge',
    'AnalyticsService': 'badge',

    'PhysicsService': 'cube',
    'CollectionService': 'cube',
    'PathfindingService': 'cube',
    'JointsService': 'cube',
    'MaterialService': 'cube',

    'VideoCaptureService': 'video',
    'VideoService': 'video',

    'PluginManagementService': 'plugin',
    'DraggerService': 'plugin',
    'HeightmapImporterService': 'plugin',
    'UIDragDetectorService': 'plugin',

    'LogService': 'gear',
    'MicroProfilerService': 'gear',
    'TestService': 'gear',
    'ReflectionService': 'gear',
    'PlacesService': 'gear',
    'UniqueIdLookupService': 'gear',
    'InstanceExtensionsService': 'gear',
    'SharedTableRegistry': 'gear',
    'NotificationService': 'notification',
    'UserService': 'players',
    'ProximityPromptService': 'proximityprompt',
    'InstanceFileSyncService': 'gear',
    'FilteredSelection': 'gear',
    'ProcessInstancePhysicsService': 'cube',
    'NetworkClient': 'network',
    'NetworkServer': 'network',
    'ScriptEditorService': 'script',
    'ScriptContext': 'script',
    'RemoteDebuggerServer': 'network',
    'PluginDebugService': 'plugin',
    'PackageService': 'plugin',
    'Visit': 'gear',
    'GuidRegistryService': 'gear',
    'Stats': 'gear',

    'PointLight': 'lighting',
    'SpotLight': 'lighting',
    'SurfaceLight': 'lighting',
    'Atmosphere': 'atmosphere',
    'Sky': 'sky',
    'BloomEffect': 'bloom',
    'BlurEffect': 'blur',
    'ColorCorrectionEffect': 'colorcorrection',
    'DepthOfFieldEffect': 'depthoffield',
    'SunRaysEffect': 'sunrays',

    'Sound': 'sound',
    'SoundGroup': 'sound',
    'ChorusSoundEffect': 'sound',
    'CompressorSoundEffect': 'sound',
    'DistortionSoundEffect': 'sound',
    'EchoSoundEffect': 'sound',
    'EqualizerSoundEffect': 'sound',
    'FlangeSoundEffect': 'sound',
    'PitchShiftSoundEffect': 'sound',
    'ReverbSoundEffect': 'sound',
    'TremoloSoundEffect': 'sound',

    'ScreenGui': 'screengui',
    'SurfaceGui': 'surfacegui',
    'BillboardGui': 'billboardgui',
    'PlayerGui': 'screengui',
    'CoreGui': 'screengui',
    'Frame': 'frame',
    'ScrollingFrame': 'frame',
    'CanvasGroup': 'frame',
    'ViewportFrame': 'viewportframe',

    'TextLabel': 'textlabel',
    'TextButton': 'textlabel',
    'TextBox': 'textlabel',
    'ImageLabel': 'image',
    'ImageButton': 'image',
    'VideoFrame': 'image',

    'UIListLayout': 'uilayout',
    'UIGridLayout': 'uilayout',
    'UITableLayout': 'uilayout',
    'UIPageLayout': 'uilayout',

    'UIAspectRatioConstraint': 'uiconstraint',
    'UISizeConstraint': 'uiconstraint',
    'UITextSizeConstraint': 'uiconstraint',

    'UICorner': 'uiconstraint',
    'UIGradient': 'uiconstraint',
    'UIPadding': 'uiconstraint',
    'UIScale': 'uiconstraint',
    'UIStroke': 'uiconstraint',

    'RemoteEvent': 'remoteevent',
    'BindableEvent': 'remoteevent',
    'RemoteFunction': 'remotefunction',
    'BindableFunction': 'remotefunction',
    'UnreliableRemoteEvent': 'remoteevent',

    'IntValue': 'intvalue',
    'NumberValue': 'intvalue',
    'BoolValue': 'boolvalue',
    'StringValue': 'stringvalue',
    'ObjectValue': 'objectvalue',
    'Color3Value': 'color3value',
    'Vector3Value': 'vector3value',
    'CFrameValue': 'cframevalue',
    'BrickColorValue': 'color3value',
    'RayValue': 'vector3value',
    'IntConstrainedValue': 'intvalue',
    'DoubleConstrainedValue': 'intvalue',

    'Animation': 'animation',
    'AnimationController': 'animation',
    'AnimationTrack': 'animation',
    'Animator': 'animation',
    'Keyframe': 'animation',
    'KeyframeSequence': 'animation',
    'Pose': 'animation',

    'Humanoid': 'humanoid',
    'HumanoidDescription': 'humanoid',
    'Accessory': 'accessory',
    'Hat': 'hat',
    'Shirt': 'shirt',
    'Pants': 'pants',
    'ShirtGraphic': 'shirt',
    'BodyColors': 'color3value',
    'CharacterMesh': 'meshpart',

    'ParticleEmitter': 'particleemitter',
    'Fire': 'particleemitter',
    'Smoke': 'particleemitter',
    'Sparkles': 'particleemitter',
    'Explosion': 'explosion',
    'Beam': 'beam',
    'Trail': 'trail',

    'Decal': 'decal',
    'Texture': 'texture',
    'SurfaceAppearance': 'texture',
    'MaterialVariant': 'texture',

    'Attachment': 'attachment',
    'Bone': 'attachment',

    'Weld': 'weld',
    'WeldConstraint': 'weld',
    'ManualWeld': 'weld',
    'Motor': 'motor',
    'Motor6D': 'motor',
    'Snap': 'weld',
    'Glue': 'weld',
    'Rotate': 'motor',
    'RotateP': 'motor',
    'RotateV': 'motor',
    'VelocityMotor': 'motor',

    'AlignOrientation': 'constraint',
    'AlignPosition': 'constraint',
    'AngularVelocity': 'constraint',
    'BallSocketConstraint': 'constraint',
    'CylindricalConstraint': 'constraint',
    'HingeConstraint': 'constraint',
    'LineForce': 'constraint',
    'LinearVelocity': 'constraint',
    'PlaneConstraint': 'constraint',
    'PrismaticConstraint': 'constraint',
    'RigidConstraint': 'constraint',
    'RodConstraint': 'constraint',
    'RopeConstraint': 'constraint',
    'SpringConstraint': 'constraint',
    'Torque': 'constraint',
    'UniversalConstraint': 'constraint',
    'VectorForce': 'constraint',
    'NoCollisionConstraint': 'constraint',

    'BodyForce': 'bodyforce',
    'BodyGyro': 'bodyforce',
    'BodyPosition': 'bodyvelocity',
    'BodyVelocity': 'bodyvelocity',
    'BodyAngularVelocity': 'bodyvelocity',
    'BodyThrust': 'bodyforce',
    'RocketPropulsion': 'bodyforce',

    'ClickDetector': 'clickdetector',
    'ProximityPrompt': 'proximityprompt',
    'DragDetector': 'clickdetector',

    'Highlight': 'highlight',
    'SelectionBox': 'selectionbox',
    'SelectionSphere': 'selectionbox',
    'BoxHandleAdornment': 'selectionbox',
    'ConeHandleAdornment': 'selectionbox',
    'CylinderHandleAdornment': 'selectionbox',
    'ImageHandleAdornment': 'selectionbox',
    'LineHandleAdornment': 'selectionbox',
    'SphereHandleAdornment': 'selectionbox',
    'WireframeHandleAdornment': 'selectionbox',

    'Tool': 'tool',
    'HopperBin': 'tool',
    'BackpackItem': 'tool',

    'Team': 'team',

    'Player': 'player',
    'Backpack': 'backpack',
    'PlayerScripts': 'folder',
    'PlayerMouse': 'clickdetector',
    'Character': 'character',

    'BlockMesh': 'blockmesh',
    'CylinderMesh': 'cylindermesh',
    'SpecialMesh': 'specialmesh',
    'FileMesh': 'specialmesh',
    'EditableMesh': 'meshpart',

    'StarterGear': 'startergear',

    'TouchTransmitter': 'touchtransmitter',

    'Dialog': 'dialog',
    'DialogChoice': 'dialog',

    'ForceField': 'forcefield',
    'DataModel': 'workspace',
  }),
);

/** Ordered keyword rules for value classes without an explicit icon; the first match wins. */
const VALUE_ICON_RULES: ReadonlyArray<IconRule> = [
  { 'keywords': ['Int', 'Number', 'Double'], 'icon': 'intvalue' },
  { 'keywords': ['Bool'], 'icon': 'boolvalue' },
  { 'keywords': ['String'], 'icon': 'stringvalue' },
  { 'keywords': ['Object', 'Instance'], 'icon': 'objectvalue' },
  { 'keywords': ['Color'], 'icon': 'color3value' },
  { 'keywords': ['Vector', 'Ray'], 'icon': 'vector3value' },
  { 'keywords': ['CFrame'], 'icon': 'cframevalue' },
];

/** Ordered keyword rules for other classes without an explicit icon; the first match wins. */
const CLASS_ICON_RULES: ReadonlyArray<IconRule> = [
  { 'keywords': ['Part', 'Mesh'], 'icon': 'part' },
  { 'keywords': ['Light', 'Atmosphere', 'Sky', 'Effect'], 'icon': 'lighting' },
  { 'keywords': ['Constraint'], 'icon': 'constraint' },
  { 'keywords': ['Weld', 'Joint', 'Snap', 'Glue'], 'icon': 'weld' },
  { 'keywords': ['Motor', 'Rotate'], 'icon': 'motor' },
  { 'keywords': ['Force', 'Velocity', 'Gyro', 'Thrust'], 'icon': 'bodyforce' },
  { 'keywords': ['Animation', 'Keyframe', 'Pose'], 'icon': 'animation' },
  { 'keywords': ['Particle', 'Fire', 'Smoke', 'Sparkle'], 'icon': 'particleemitter' },
  { 'keywords': ['Beam'], 'icon': 'beam' },
  { 'keywords': ['Trail'], 'icon': 'trail' },
  { 'keywords': ['Humanoid'], 'icon': 'humanoid' },
  { 'keywords': ['Gui'], 'icon': 'frame' },
  { 'keywords': ['UILayout', 'Layout'], 'icon': 'uilayout' },
  { 'keywords': ['UIConstraint', 'UI'], 'icon': 'uiconstraint' },
  { 'keywords': ['Text'], 'icon': 'textlabel' },
  { 'keywords': ['Image', 'Video'], 'icon': 'image' },
  { 'keywords': ['Button'], 'icon': 'textlabel' },
  { 'keywords': ['Sound'], 'icon': 'sound' },
  { 'keywords': ['Remote', 'Bindable'], 'icon': 'remoteevent' },
  { 'keywords': ['Decal', 'Texture', 'Surface'], 'icon': 'decal' },
  { 'keywords': ['Click', 'Drag'], 'icon': 'clickdetector' },
  { 'keywords': ['Proximity'], 'icon': 'proximityprompt' },
  { 'keywords': ['Selection', 'Highlight', 'Adornment'], 'icon': 'highlight' },
  { 'keywords': ['Attachment', 'Bone'], 'icon': 'attachment' },
  { 'keywords': ['Tool', 'Accessory'], 'icon': 'tool' },
  { 'keywords': ['Provider'], 'icon': 'database' },
  { 'keywords': ['Service'], 'icon': 'gear' },
];

/**
 * Picks the icon of the first rule with a keyword contained in the class name.
 */
const matchIcon = (className: string, rules: ReadonlyArray<IconRule>, fallback: string): string =>
  rules.find(rule => rule.keywords.some(keyword => className.includes(keyword)))?.icon ?? fallback;

/**
 * TreeDataProvider for displaying the live Roblox game hierarchy
 */
export class GameTreeDataProvider implements TreeDataProvider<GameTreeItem>, TreeDragAndDropController<GameTreeItem> {
  private _onDidChangeTreeData = new EventEmitter<GameTreeItem | undefined>();
  readonly onDidChangeTreeData: Event<GameTreeItem | undefined> = this._onDidChangeTreeData.event;

  private rootNodes: ReadonlyArray<GameTreeNode> = [];
  private reparentCallback: ReparentCallback | undefined;
  private requestChildrenCallback: RequestChildrenCallback | undefined;
  private extensionPath: string;
  /** Cache of fetched children by JSON-serialized path */
  private childrenCache: Map<string, CachedChildren> = new Map();
  private readonly searchVisitedPaths = new Set<string>();
  private readonly iconCache = new Map<string, Uri>();
  /** Search state */
  private searchOptions: SearchOptions | undefined;
  private searchResults: GameTreeItem[] = [];

  /** Drag and drop MIME types */
  readonly dropMimeTypes = [GAME_TREE_MIME_TYPE];
  readonly dragMimeTypes = [GAME_TREE_MIME_TYPE];

  constructor(extensionPath: string) {
    this.extensionPath = extensionPath;
  }

  /**
   * Gets the current search query if search is active
   */
  get isSearchActive(): boolean {
    return this.searchOptions !== undefined;
  }

  /**
   * Gets the current search query
   */
  get searchQuery(): string | undefined {
    return this.searchOptions?.query;
  }

  /**
   * Registers a callback for handling reparent operations
   * @param callback - Function to call when an item is dropped onto another
   */
  onReparent = (callback: ReparentCallback): void => void (this.reparentCallback = callback);

  /**
   * Registers a callback for requesting children of a node (lazy loading)
   * @param callback - Function to call when children need to be fetched
   */
  onRequestChildren = (callback: RequestChildrenCallback): void => void (this.requestChildrenCallback = callback);

  /**
   * Refreshes the tree with new game tree data, merging with existing deep data
   * so that shallow updates don't destroy the initially-loaded deep tree.
   * @param nodes - Array of root-level game tree nodes (services)
   */
  refresh = (nodes: ReadonlyArray<GameTreeNode>): void => {
    this.rootNodes = this.mergeNodeTrees(this.rootNodes, nodes);
    this._onDidChangeTreeData.fire(undefined);
  };

  /**
   * Clears the tree (called on disconnect)
   */
  clear = (): void => {
    this.rootNodes = [];
    this.childrenCache.clear();
    this.searchOptions = undefined;
    this.searchResults = [];
    this._onDidChangeTreeData.fire(undefined);
  };

  /**
   * Sets the search filter and triggers a search
   */
  setSearchFilter = (query: string, options: { byName: boolean; byClass: boolean }): void => {
    this.searchOptions = {
      'query': query.toLowerCase(),
      'searchByName': options.byName,
      'searchByClass': options.byClass,
    };
    this.performSearch();
    this._onDidChangeTreeData.fire(undefined);
  };

  /**
   * Clears the search and restores normal view
   */
  clearSearch = (): void => {
    this.searchOptions = undefined;
    this.searchResults = [];
    this._onDidChangeTreeData.fire(undefined);
  };

  /**
   * Performs the search across the cached tree
   */
  private performSearch = (): void => {
    this.searchVisitedPaths.clear();
    if (this.searchOptions === undefined) {
      this.searchResults = [];
      return;
    }

    const results: GameTreeItem[] = [];
    const { query, searchByName, searchByClass } = this.searchOptions;

    const searchNode = (node: GameTreeNode, path: ReadonlyArray<string>, isService: boolean): void => {
      const pathKey = path.join('\x1f');
      if (this.searchVisitedPaths.has(pathKey)) return;
      this.searchVisitedPaths.add(pathKey);
      const matchesName = searchByName && node.name.toLowerCase().includes(query);
      const matchesClass = searchByClass && node.className.toLowerCase().includes(query);

      if (matchesName || matchesClass)
        results.push({
          'name': node.name,
          'className': node.className,
          'path': path,
          'children': undefined,
          'hasChildren': false,
          'isService': isService,
        });

      if (node.children !== undefined)
        for (const child of node.children) searchNode(child, [...path, child.name], false);
    };

    for (const node of this.rootNodes) searchNode(node, [node.name], true);

    for (const cached of this.childrenCache.values())
      for (const child of cached.children) searchNode(child, [...cached.path, child.name], false);

    this.searchResults = results;
  };

  /**
   * Strips the \0index suffix from path segments for display purposes.
   */
  private static cleanPathForDisplay = (pathSegments: ReadonlyArray<string>): string =>
    pathSegments
      .map(segment => {
        const nullIndex = segment.indexOf('\0');
        return nullIndex >= 0 ? segment.substring(0, nullIndex) : segment;
      })
      .join('.');

  private static contextValueFor = (element: GameTreeItem): string => {
    if (element.isService) return 'service';
    return Object.prototype.hasOwnProperty.call(SCRIPT_CLASSES, element.className) ? 'script' : 'instance';
  };

  getTreeItem = (element: GameTreeItem): TreeItem => {
    const displayPath = GameTreeDataProvider.cleanPathForDisplay(element.path);

    if (this.searchOptions !== undefined) {
      const item = new TreeItem(element.name, TreeItemCollapsibleState.None);
      item.description = `${element.className} — game.${displayPath}`;
      item.tooltip = `${element.className}\nPath: game.${displayPath}`;
      item.contextValue = GameTreeDataProvider.contextValueFor(element);
      item.iconPath = this.getIconForClass(element.className);
      return item;
    }

    const hasChildren = element.hasChildren === true || (element.children !== undefined && element.children.length > 0);
    const item = new TreeItem(
      element.name,
      hasChildren ? TreeItemCollapsibleState.Collapsed : TreeItemCollapsibleState.None,
    );
    item.description = element.className;
    item.tooltip = `${element.className}\nPath: game.${displayPath}`;
    item.contextValue = GameTreeDataProvider.contextValueFor(element);
    item.iconPath = this.getIconForClass(element.className);
    return item;
  };

  /**
   * Maps child nodes to GameTreeItems, disambiguating duplicate names
   * by appending \0index to path segments when siblings share a name.
   */
  private mapChildrenToItems = (
    children: ReadonlyArray<GameTreeNode>,
    parentPath: ReadonlyArray<string>,
    isService = false,
  ): GameTreeItem[] => {
    const nameFrequency = new Map<string, number>();
    for (const child of children) nameFrequency.set(child.name, (nameFrequency.get(child.name) ?? 0) + 1);

    if (nameFrequency.size === children.length)
      return children.map(child => ({
        'name': child.name,
        'className': child.className,
        'path': [...parentPath, child.name],
        'children': child.children,
        'hasChildren': child.hasChildren,
        isService,
      }));

    const nameIndex = new Map<string, number>();

    return children.map(child => {
      const frequency = nameFrequency.get(child.name) ?? 0;
      const index = nameIndex.get(child.name) ?? 0;
      nameIndex.set(child.name, index + 1);

      const pathSegment = frequency > 1 ? `${child.name}\0${index}` : child.name;

      return {
        'name': child.name,
        'className': child.className,
        'path': [...parentPath, pathSegment],
        'children': child.children,
        'hasChildren': child.hasChildren,
        isService,
      };
    });
  };

  getChildren = async (element?: GameTreeItem): Promise<GameTreeItem[]> => {
    if (this.searchOptions !== undefined) return element === undefined ? this.searchResults : [];

    if (element === undefined) return this.mapChildrenToItems(this.rootNodes, [], true);

    if (element.children !== undefined && element.children.length > 0)
      return this.mapChildrenToItems(element.children, element.path);

    const pathKey = element.path.join('\x1f');
    const cached = this.childrenCache.get(pathKey);
    if (cached !== undefined) return this.mapChildrenToItems(cached.children, element.path);

    if (element.hasChildren === true && this.requestChildrenCallback !== undefined) {
      const fetchedChildren = await this.requestChildrenCallback(element.path);
      if (fetchedChildren !== undefined && fetchedChildren.length > 0) {
        this.childrenCache.set(pathKey, { 'path': element.path, 'children': fetchedChildren });
        return this.mapChildrenToItems(fetchedChildren, element.path);
      }
    }

    return [];
  };

  /**
   * Called when starting to drag items
   */
  handleDrag = (source: readonly GameTreeItem[], dataTransfer: DataTransfer, _token: CancellationToken): void => {
    const draggableItems = source.filter(item => item.isService === false);
    if (draggableItems.length === 0) return;

    const paths = draggableItems.map(item => item.path);
    dataTransfer.set(GAME_TREE_MIME_TYPE, new DataTransferItem(JSON.stringify(paths)));
  };

  /**
   * Called when items are dropped
   */
  handleDrop = async (
    target: GameTreeItem | undefined,
    dataTransfer: DataTransfer,
    _token: CancellationToken,
  ): Promise<void> => {
    if (target === undefined || this.reparentCallback === undefined) return;

    const transferItem = dataTransfer.get(GAME_TREE_MIME_TYPE);
    if (transferItem === undefined) return;

    const paths: unknown = JSON.parse(await transferItem.asString());
    if (isPathList(paths) === false) return;

    for (const sourcePath of paths) {
      if (this.isParentOrSelf(sourcePath, target.path)) continue;

      await this.reparentCallback(sourcePath, target.path);
    }
  };

  /**
   * Checks if target is a parent of or the same as source
   */
  private isParentOrSelf = (sourcePath: ReadonlyArray<string>, targetPath: ReadonlyArray<string>): boolean => {
    if (targetPath.length < sourcePath.length) return false;
    return sourcePath.every((segment, i) => segment === targetPath[i]);
  };

  /**
   * Merges updated (shallow) tree data with existing (deep) tree data.
   * Preserves deeper children from the existing tree when the update only has hasChildren flags.
   */
  private mergeNodeTrees = (
    existing: ReadonlyArray<GameTreeNode>,
    updated: ReadonlyArray<GameTreeNode>,
  ): ReadonlyArray<GameTreeNode> => {
    if (existing.length === 0) return updated;

    const existingByName = new Map<string, GameTreeNode[]>();
    for (const node of existing) {
      const list = existingByName.get(node.name) ?? [];
      list.push(node);
      existingByName.set(node.name, list);
    }

    const consumed = new Map<string, number>();

    return updated.map(newNode => {
      const list = existingByName.get(newNode.name);
      const idx = consumed.get(newNode.name) ?? 0;
      consumed.set(newNode.name, idx + 1);

      const existingNode = list?.[idx];
      if (existingNode === undefined) return newNode;

      if (newNode.children !== undefined && newNode.children.length > 0) {
        if (existingNode.children !== undefined && existingNode.children.length > 0)
          return {
            'name': newNode.name,
            'className': newNode.className,
            'children': this.mergeNodeTrees(existingNode.children, newNode.children),
          };
        return newNode;
      }

      if (newNode.hasChildren === true && existingNode.children !== undefined && existingNode.children.length > 0)
        return existingNode;

      return newNode;
    });
  };

  private getIconForClass = (className: string): Uri => {
    const cached = this.iconCache.get(className);
    if (cached !== undefined) return cached;

    const iconName =
      CLASS_ICON_MAP.get(className) ??
      (className.includes('Value')
        ? matchIcon(className, VALUE_ICON_RULES, 'intvalue')
        : matchIcon(className, CLASS_ICON_RULES, 'default'));

    const uri = Uri.file(path.join(this.extensionPath, 'images', `${iconName}.svg`));
    this.iconCache.set(className, uri);
    return uri;
  };
}
